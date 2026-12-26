// @external-acceptance-file
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { installChrome, chromeArchiveUrl, chromeDownloadBase, domesticChromeDownloadBase, officialChromeDownloadBase } from "../src/chrome-install";
import { createZip, updateZipCrc } from "../src/zip";
import { operatorPrintChrome, printOperatorHtml } from "../src/operator-print";
import { pause } from "../src/chrome-session";
import { SharedProjection } from "../src/browser-projection";
import { WorkbenchSockets, WorkbenchViewer, type ViewerSocket } from "../src/browser-socket";
import { BrowserWorkbench } from "../src/browser-workbench";
import { SqliteStore } from "../src/db";
import type { SecretProvider } from "../src/providers";
import { FakeClock, SystemClock } from "../src/legacy/foundation";
import type { BrowserAuthorizations } from "../src/browser-authorization";
import { ManagedBrowser } from "../src/managed-browser";
import { browserAddress, browserPageAction } from "../src/managed-browser-page";
import { chromeFullVersion, locateChrome, pinnedChromeMajor } from "../src/chrome-locate";
import { browserRuntimeSettings, cloakBrowserModulePath, localCdpUrl } from "../src/browser-runtime";

function chromeFixture() {
  const platform = process.platform === "win32" ? (process.arch === "ia32" ? "win32" : "win64")
    : process.platform === "darwin" ? "mac-" + process.arch : process.arch === "arm64" ? "linux-arm64" : "linux64";
  const binary = process.platform === "darwin" ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    : process.platform === "win32" ? "chrome.exe" : "chrome";
  return { platform, binary: "chrome-" + platform + "/" + binary };
}

function preserveEnv(...keys: string[]) {
  const before = keys.map(key => [key, process.env[key]] as const);
  return () => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

// Chrome archives use deflate and Unix executable flags. The business ZIP writer emits stored files.
function compressedChromeZip(binary: string, bytes: Buffer) {
  const name = Buffer.from(binary);
  const compressed = deflateRawSync(bytes);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE((updateZipCrc(bytes) ^ 0xffffffff) >>> 0, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(0x0314, 4);
  local.copy(central, 6, 4);
  central.writeUInt16LE(0o100755, 40);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}

test("bound browser actions recheck authority and document after asynchronous lookup before dispatch", async () => {
  const url = "https://example.invalid/form";
  const calls: string[] = [];
  let loaderId = "initial", revoke = false, focused = true, failure: string | undefined;
  const chrome = { async send(method: string, params: { type?: string }) {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame", loaderId, url } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { title: "", url, point: { x: 8, y: 8 }, matches: focused, failure } } };
    calls.push(params.type ?? method);
    if (params.type === "mouseMoved") loaderId = "changed";
    if (params.type === "keyUp") revoke = true;
    return {};
  } };
  const check = async () => {};
  const fence = (phase: "prepare" | "dispatch") => {
    if (phase === "dispatch" && revoke) throw Error("revoked");
  };
  const send = (action: Parameters<typeof browserPageAction>[2]) =>
    browserPageAction(chrome as never, "tab", action, ["https://example.invalid"], 1, false, false, check, fence);
  await expect(send({ type: "press", key: "Enter" })).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
  await expect(send({ type: "click", selector: "#go" })).rejects.toMatchObject({ code: "BROWSER_ELEMENT_UNAVAILABLE" });
  expect(calls).toEqual(["mouseMoved"]);
  calls.length = 0;
  failure = "missing";
  await expect(send({ type: "fill", selector: "#form", text: "value" })).rejects.toMatchObject({ code: "BROWSER_ELEMENT_UNAVAILABLE" });
  failure = undefined;
  focused = false;
  await expect(send({ type: "fill", selector: "#form", text: "value" })).rejects.toMatchObject({ code: "BROWSER_ELEMENT_UNAVAILABLE" });
  await expect(send({ type: "press", selector: "#go", key: "Enter" })).rejects.toMatchObject({ code: "BROWSER_ELEMENT_UNAVAILABLE" });
  expect(calls).toEqual([]);
  focused = true;
  revoke = true;
  await expect(send({ type: "press", selector: "#go", key: "Enter" })).rejects.toThrow("revoked");
  expect(calls).toEqual([]);
  revoke = false;
  await expect(send({ type: "fill", selector: "#form", text: "value" })).rejects.toThrow("revoked");
  expect(calls).toEqual(["rawKeyDown", "keyUp"]);
});

test("managed Chrome starts disabled and saves distinct named accounts", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-browser-state-"));
  const browser = new ManagedBrowser({ root });
  try {
    expect(browser.status()).toEqual({ enabled: false, state: "disabled" });
    expect(browser.createAccount({ id: "account:one", name: "账号一" })).toEqual({ id: "account:one", name: "账号一" });
    expect(browser.createAccount({ id: "account:two", name: "账号二" })).toEqual({ id: "account:two", name: "账号二" });
    expect(new ManagedBrowser({ root }).accounts()).toEqual(browser.accounts());
    expect(() => browser.createAccount({ id: "../escaped", name: "无效" })).toThrow();
    expect(() => browserAddress("file:///C:/Windows/System32")).toThrow();
    expect(() => browserAddress("https://user:password@example.com/")).toThrow();
    expect(() => browserAddress("http://localhost:3000/")).toThrow();
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("an existing Chrome installation can be reused offline without reporting download progress", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-browser-cache-"));
  const version = "158.0.8100.1";
  const { platform, binary } = chromeFixture();
  const executable = join(root, version, binary);
  const restore = preserveEnv("MAO_CHROME_MAJOR", "MAO_CHROME_CFT_VERSION");
  try {
    delete process.env.MAO_CHROME_MAJOR;
    delete process.env.MAO_CHROME_CFT_VERSION;
    mkdirSync(dirname(executable), {recursive:true});
    writeFileSync(executable, new Uint8Array());
    writeFileSync(join(root, "current.json"), JSON.stringify({version, platform}), "utf8");
    const progress: number[] = [];
    expect(await installChrome(root, AbortSignal.abort(), percent => progress.push(percent))).toEqual({version, executable});
    expect(progress).toEqual([]);
  } finally {
    restore();
    rmSync(root, {recursive:true, force:true});
  }
});

test("Chrome installs from a verified ZIP with Bun alone and rejects paths outside its package", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-chrome-install-"));
  const { binary, platform } = chromeFixture();
  const version = "166.0.1234.1";
  const restore = preserveEnv("MAO_CHROME_MAJOR", "MAO_CHROME_CFT_VERSION", "MAO_CHROME_DOWNLOAD_MIRROR", "PATH");
  const bytes = Buffer.from("fixture executable");
  let zip: Uint8Array = compressedChromeZip(binary, bytes);
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname !== `/${version}/${platform}/chrome-${platform}.zip`) return new Response(null, {status:404});
    return new Response(new Uint8Array(zip), { headers: { "content-md5": createHash("md5").update(zip).digest("base64") } });
  } });
  try {
    process.env.PATH = root;
    process.env.MAO_CHROME_MAJOR = "166";
    process.env.MAO_CHROME_CFT_VERSION = version;
    process.env.MAO_CHROME_DOWNLOAD_MIRROR = site.url.origin;
    const progress: number[] = [];
    const attempt = (dir: string) => installChrome(join(root, dir), new AbortController().signal, percent => progress.push(percent));
    const installed = await attempt("ok");
    expect(installed).toEqual({ version, executable: join(root, "ok", version, binary) });
    expect(await Bun.file(installed.executable).text()).toBe(bytes.toString());
    if (process.platform !== "win32") expect(statSync(installed.executable).mode & 0o777).toBe(0o755);
    expect(progress.at(0)).toBe(0);
    expect(progress.at(-1)).toBe(100);
    process.env.MAO_CHROME_MAJOR = "167";
    await expect(attempt("ok")).rejects.toMatchObject({ code: "BROWSER_CHROME_VERSION_UNSUPPORTED" });
    process.env.MAO_CHROME_MAJOR = "166";
    zip = await createZip(new Map([[binary, bytes], ["other/binary", bytes]]));
    await expect(attempt("invalid")).rejects.toMatchObject({ code: "BROWSER_EXTRACT_FAILED" });
    expect(existsSync(join(root, "invalid", "current.json"))).toBe(false);
    zip = await createZip(new Map([[binary, bytes]]));
    zip[Buffer.from(zip).indexOf(bytes)] ^= 1;
    await expect(attempt("corrupt")).rejects.toMatchObject({ code: "BROWSER_EXTRACT_FAILED" });
    expect(existsSync(join(root, "corrupt", "current.json"))).toBe(false);
  } finally {
    restore();
    site.stop(true);
    rmSync(root, {recursive:true,force:true});
  }
});

test("Chrome downloads use a domestic or international mirror based on region", async () => {
  const previousCountry = process.env.MAO_GEOIP_COUNTRY;
  const previousMirror = process.env.MAO_CHROME_DOWNLOAD_MIRROR;
  try {
    process.env.MAO_GEOIP_COUNTRY = "CN";
    delete process.env.MAO_CHROME_DOWNLOAD_MIRROR;
    expect(await chromeDownloadBase()).toBe(domesticChromeDownloadBase);
    expect(chromeArchiveUrl(domesticChromeDownloadBase, "158.0.8127.107", "win64"))
      .toBe("https://cdn.npmmirror.com/binaries/chrome-for-testing/158.0.8127.107/win64/chrome-win64.zip");
    process.env.MAO_GEOIP_COUNTRY = "US";
    expect(await chromeDownloadBase()).toBe(officialChromeDownloadBase);
    process.env.MAO_CHROME_DOWNLOAD_MIRROR = "https://mirror.example/chrome/";
    expect(await chromeDownloadBase()).toBe("https://mirror.example/chrome");
    process.env.MAO_CHROME_DOWNLOAD_MIRROR = "file:///tmp/chrome";
    await expect(chromeDownloadBase()).rejects.toMatchObject({ code: "BROWSER_DOWNLOAD_MIRROR_INVALID" });
  } finally {
    if (previousCountry === undefined) delete process.env.MAO_GEOIP_COUNTRY;
    else process.env.MAO_GEOIP_COUNTRY = previousCountry;
    if (previousMirror === undefined) delete process.env.MAO_CHROME_DOWNLOAD_MIRROR;
    else process.env.MAO_CHROME_DOWNLOAD_MIRROR = previousMirror;
  }
});

test("host Chrome uses its reported version unless a major is explicitly pinned", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-chrome-locate-"));
  const executable = join(root, "chrome.exe");
  const restore = preserveEnv("MAO_CHROME_MAJOR", "MAO_CHROME_EXECUTABLE");
  try {
    delete process.env.MAO_CHROME_MAJOR;
    process.env.MAO_CHROME_EXECUTABLE = executable;
    writeFileSync(executable, "");
    expect(locateChrome(executable)).toBe(executable);
    expect(() => locateChrome(join(root, "missing.exe"))).toThrow();
    expect(() => locateChrome(root)).toThrow();
    expect(pinnedChromeMajor("158")).toBe(158);
    expect(pinnedChromeMajor("")).toBeUndefined();
    expect(chromeFullVersion("Chrome/159.0.0.0")).toBe("159.0.0.0");
    expect(() => chromeFullVersion("invalid")).toThrow();
    expect(await operatorPrintChrome({})).toEqual({ executable, major: undefined, driver: "rebrowser" });
    process.env.MAO_CHROME_MAJOR = "158";
    expect(await operatorPrintChrome({})).toEqual({ executable, major: 158, driver: "rebrowser" });
    expect(() => chromeFullVersion("Chrome/159.0.0.0")).toThrow();
    expect(() => pinnedChromeMajor("158.0")).toThrow();
    expect(chromeFullVersion("Chrome/158.0.8127.107", 158)).toBe("158.0.8127.107");
    expect(chromeFullVersion("HeadlessChrome/158.0.8127.107", 158)).toBe("158.0.8127.107");
    expect(() => chromeFullVersion("Chrome/159.0.0.0", 158)).toThrow();
  } finally {
    restore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("browser runtime selects CloakBrowser externally and limits Chrome CDP to loopback", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-cloakbrowser-driver-"));
  const restore = preserveEnv("MAO_BROWSER_DRIVER", "MAO_CLOAKBROWSER_ROOT", "MAO_CHROME_CDP_URL");
  const packageRoot = join(root, "node_modules", "cloakbrowser");
  try {
    mkdirSync(join(packageRoot, "dist"), { recursive: true });
    writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "cloakbrowser", version: "0.8.1" }));
    writeFileSync(join(packageRoot, "dist", "puppeteer.js"), "export async function launchPersistentContext() {}\n");
    process.env.MAO_BROWSER_DRIVER = "cloakbrowser";
    process.env.MAO_CLOAKBROWSER_ROOT = root;
    expect(browserRuntimeSettings()).toEqual({ driver: "cloakbrowser", cloakRoot: root });
    expect(cloakBrowserModulePath(root)).toBe(join(packageRoot, "dist", "puppeteer.js"));
    expect(browserRuntimeSettings({ MAO_BROWSER_DRIVER: "rebrowser" })).toEqual({ driver: "rebrowser" });

    process.env.MAO_BROWSER_DRIVER = "rebrowser";
    process.env.MAO_CHROME_CDP_URL = "http://127.0.0.1:9222";
    expect(browserRuntimeSettings()).toEqual({ driver: "rebrowser", connectUrl: "http://127.0.0.1:9222" });
    expect(localCdpUrl("http://127.0.0.1:9222/")).toBe("http://127.0.0.1:9222");
    for (const url of ["http://localhost:9222", "http://0.0.0.0:9222", "https://127.0.0.1:9222",
      "http://127.0.0.1:9222/devtools", "http://127.0.0.1:9222?target=other", "http://user@127.0.0.1:9222"]) {
      expect(() => localCdpUrl(url)).toThrow();
    }
    process.env.MAO_BROWSER_DRIVER = "cloakbrowser";
    expect(() => browserRuntimeSettings()).toThrow("本机 Chrome CDP 连接只能与 rebrowser 驱动同时使用");
    process.env.MAO_BROWSER_DRIVER = "unsupported";
    delete process.env.MAO_CHROME_CDP_URL;
    expect(() => browserRuntimeSettings()).toThrow("MAO_BROWSER_DRIVER 只支持 rebrowser 或 cloakbrowser");
  } finally {
    restore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Chrome CDP connection cannot silently share one profile across named browser accounts", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-cdp-account-"));
  const browser = new ManagedBrowser({ root, connectUrl: "http://127.0.0.1:9222" });
  try {
    browser.createAccount({ id: "attached", name: "Attached Chrome" });
    expect(() => browser.createAccount({ id: "second", name: "Second account" }))
      .toThrow("连接本机 Chrome 时只能配置一个内置浏览器账号");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tab consumers share the producer and only the last unsubscribe stops Chrome capture", async () => {
  let opens=0, empty=0;
  let source!:ReadableStreamDefaultController<Uint8Array>, signal!:AbortSignal;
  const projection=new SharedProjection(async cancel=>{
    opens++; signal=cancel;
    return new ReadableStream({start(controller){source=controller; cancel.addEventListener("abort",()=>controller.close());}});
  },async()=>new Uint8Array([9]),()=>{empty++;},new FakeClock());
  const first:number[]=[], second:number[]=[];
  const a=projection.subscribe({frame:image=>first.push(image[0]),ended:()=>{}});
  const b=projection.subscribe({frame:image=>second.push(image[0]),ended:()=>{}});
  source.enqueue(new Uint8Array([0,0,0,1,1]));
  await pause(2);
  a.stop(); expect(signal.aborted).toBe(false);
  source.enqueue(new Uint8Array([0,0,0,1,2]));
  await pause(2);
  expect(first).toEqual([1]); expect(second).toEqual([1,2]); expect(opens).toBe(1);
  b.stop(); expect(signal.aborted).toBe(true); expect(empty).toBe(1);
});

test("a viewer joining a stationary watched tab receives its detail frame without another compositor update", async () => {
  let frames!: ReadableStreamDefaultController<Uint8Array>;
  const projection=new SharedProjection(async signal=>new ReadableStream({start(controller){
    frames=controller;
    signal.addEventListener("abort",()=>controller.close());
  }}),async()=>Uint8Array.of(9),()=>{},new FakeClock());
  const watcherFrames:number[]=[];
  let observed!:()=>void;
  const firstFrame=new Promise<void>(resolve=>{observed=resolve;});
  const watcher=projection.subscribe({frame:image=>{watcherFrames.push(image[0]);observed();},ended:()=>{}});
  try {
    frames.enqueue(Uint8Array.of(0,0,0,1,1));
    await firstFrame;
    expect(watcherFrames).toEqual([1]);
    const displayed:number[]=[];
    let painted!:()=>void;
    const ready=new Promise<void>(resolve=>{painted=resolve;});
    const viewer=projection.subscribe({detail:true,frame:image=>{
      displayed.push(image[0]);
      if (image[0]===9) painted();
    },ended:()=>{}});
    try {
      await ready;
      expect(displayed).toEqual([1,9]);
      expect(watcherFrames).toEqual([1]);
    } finally {viewer.stop();}
  } finally {watcher.stop();}
});

test("workbench socket tickets are origin-bound, short lived and consumed once", async () => {
  const root=mkdtempSync(join(tmpdir(),"mao-socket-ticket-"));
  const chrome=new ManagedBrowser({root}), clock=new FakeClock();
  const sockets=new WorkbenchSockets(chrome,{} as BrowserAuthorizations,clock,()=>false);
  const origin="http://127.0.0.1:7000";
  const issue=()=>sockets.ticket(origin,async()=>Response.json({}))!.ticket;
  const server={upgrade:(_req:Request,_options:{data:ViewerSocket["data"];headers:Record<string,string>})=>true};
  const upgrade=(ticket:string,from=origin)=>sockets.upgrade(new Request(origin+"/api/v1/browser/socket",{headers:{origin:from,"sec-websocket-protocol":"mao.browser.v1,"+ticket}}),server);
  try {
    const ticket=issue();
    expect(upgrade(ticket,"https://example.org")?.status).toBe(403);
    expect(upgrade(ticket)).toBeUndefined();
    expect(upgrade(ticket)?.status).toBe(403);
    const expired=issue(); await clock.sleep(21); expect(upgrade(expired)?.status).toBe(403);
  } finally {sockets.close();await chrome.close();rmSync(root,{recursive:true,force:true});}
});

test("TLS-terminating proxies can present tickets only from the configured public origin", () => {
  const upstream="http://127.0.0.1:3000";
  const origin="https://mao.example";
  const chrome={subscribe:()=>()=>{}} as unknown as ManagedBrowser;
  const sockets=new WorkbenchSockets(chrome,{} as BrowserAuthorizations,new FakeClock(),()=>false,origin);
  const ticket=sockets.ticket(origin,async()=>Response.json({}))!.ticket;
  const connect=(requestOrigin:string)=>sockets.upgrade(new Request(upstream+"/api/v1/browser/socket",{
    headers:{origin:requestOrigin,"sec-websocket-protocol":"mao.browser.v1,"+ticket},
  }),{upgrade:()=>true});
  try {
    expect(connect("https://elsewhere.example")?.status).toBe(403);
    expect(connect(origin)).toBeUndefined();
    expect(connect(origin)?.status).toBe(403);
  } finally {sockets.close();}
});

test("the full workbench setting is independently persisted and suspends HTTP projection", async () => {
  const store = new SqliteStore(":memory:",":memory:");
  const origin = "http://localhost:8000";
  store.setPlatformRecord("browser.workbench",{ enabled:true, origin:"https://factory.example" });
  let chromeEnabled = false;
  let captureCount = 0;
  let streamSignal: AbortSignal | undefined;
  const chrome = {
    status: () => ({ enabled:chromeEnabled,state:chromeEnabled ? "ready" : "disabled" }),
    setEnabled: (enabled:boolean) => { chromeEnabled = enabled; },
    subscribe: () => () => {},
    close: () => Promise.resolve(),
    openTab: () => Promise.resolve(),
    capture: async () => { captureCount++; return {bytes:new Uint8Array([1,2]),width:1,height:2}; },
    screencast: async (_account:string,_tab:string,_viewport:unknown,signal:AbortSignal) => {
      streamSignal = signal;
      return new ReadableStream({start(controller){signal.addEventListener("abort",()=>controller.close());}});
    },
  } as unknown as ManagedBrowser;
  const makeWorkbench = () => new BrowserWorkbench(chrome,store,{} as SecretProvider,()=>{});
  let workbench = makeWorkbench();
  const access = {admin:true,mailbox:false,canProject:()=>true};
  const get = (path:string) => workbench.handle(new Request(origin+"/api/v1/browser"+path),access);
  const set = (patch:unknown) => workbench.handle(new Request(origin+"/api/v1/browser/settings",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(patch),
  }),access);
  const frame = "/accounts/account-one/tabs/tab-one/frame";
  const stream = "/accounts/account-one/tabs/tab-one/stream?width=640&height=480";
  try {
    expect(await (await get("/status")).json()).toMatchObject({enabled:true,showWorkbench:false});
    expect(await (await get(frame)).json()).toMatchObject({code:"BROWSER_WORKBENCH_HIDDEN"});
    expect((await get(stream)).status).toBe(403);
    expect(captureCount).toBe(0);
    expect((await set({showWorkbench:"true"})).status).toBe(400);
    expect(await (await set({showWorkbench:true})).json()).toMatchObject({enabled:true,showWorkbench:true});
    expect(store.getPlatformRecord("browser.workbench")?.value.origin).toBe("https://factory.example");
    expect((await get(frame)).status).toBe(200);
    const reader = (await get(stream)).body!.getReader();
    const received = reader.read();
    expect(streamSignal?.aborted).toBe(false);
    expect(await (await set({showWorkbench:false})).json()).toMatchObject({enabled:true,showWorkbench:false});
    expect(streamSignal?.aborted).toBe(true);
    expect(await received).toMatchObject({done:true});
    expect((await get(frame)).status).toBe(403);
    await Promise.all([set({enabled:false}),set({showWorkbench:true})]);
    await workbench.close();
    workbench = makeWorkbench();
    expect(await (await get("/status")).json()).toMatchObject({enabled:false,showWorkbench:true});
  } finally {
    await workbench.close();
    store.close();
  }
});

test("a WebSocket cannot start a full projection while hidden or continue one after hiding", async () => {
  let visible = false;
  let subscription: {signal:AbortSignal; frame:(image:Uint8Array)=>void} | undefined;
  let previews = 0;
  const chrome = {
    status: () => ({enabled:true,state:"ready"}),
    openTab: () => Promise.resolve(),
    workspaceTabs: async () => ({tabs:[{id:"tab-one",accountId:"account-one"}],defaultAccountId:"account-one"}),
    subscribeFrames: async (_account:string,_tab:string,_viewport:unknown,consumer:{frame:(image:Uint8Array)=>void},signal:AbortSignal) => {
      previews++;
      subscription = {signal,frame:consumer.frame};
      return {pressure:()=>{}};
    },
  } as unknown as ManagedBrowser;
  const viewer = new WorkbenchViewer(chrome,{} as BrowserAuthorizations,async()=>Response.json({}),()=>{},new FakeClock(),()=>visible);
  const messages: Array<string | Uint8Array> = [];
  viewer.open({
    data:{viewer},send(message){messages.push(message);return 1;},close(){},getBufferedAmount:()=>0,
  });
  const watch = () => viewer.receive(JSON.stringify({type:"watch",workspace:true}));
  const view = () => viewer.receive(JSON.stringify({type:"view",account:"account-one",tab:"tab-one",width:640,height:480,scale:1,generation:1}));
  const state = () => JSON.parse(messages.filter((message):message is string => typeof message === "string").at(-1)!);
  const frames = () => messages.filter(message => typeof message !== "string");
  try {
    watch(); view();
    await pause(1);
    expect(state()).toMatchObject({status:{showWorkbench:false}});
    expect(state().workspace).toBeUndefined();
    expect(previews).toBe(0);
    visible = true;
    viewer.refresh();
    view();
    await pause(1);
    expect(state()).toMatchObject({status:{showWorkbench:true},workspace:{defaultAccountId:"account-one"}});
    subscription!.frame(new Uint8Array([1]));
    expect(frames()).toHaveLength(1);
    visible = false;
    viewer.refresh();
    expect(subscription!.signal.aborted).toBe(true);
    subscription!.frame(new Uint8Array([2]));
    view();
    await pause(1);
    expect(previews).toBe(1);
    expect(frames()).toHaveLength(1);
    expect(state()).toMatchObject({status:{showWorkbench:false}});
    expect(state().workspace).toBeUndefined();
  } finally {
    viewer.close();
  }
});

test("scoped authorization preview survives an unbounded web deadline and fences input and revocation", async () => {
  let active = true;
  const clock = new FakeClock();
  let origin = "https://example.test";
  const calls: string[] = [];
  let preview: { signal: AbortSignal; frame(image: Uint8Array): void } | undefined;
  const chrome = {
    status: () => ({enabled:true,state:"ready"}),
    async currentDialog() {},
    async claim() { calls.push("claim"); return {token:"lease-one"}; },
    checkHumanControl() {},
    async finishControl(_:string, __:string, token:string, mode:string) {
      expect(token).toBe("lease-one");
      expect(mode).toBe("pause");
      calls.push("release");
    },
    async beginAuthorizationProjection() { calls.push("private"); },
    endAuthorizationProjection() { calls.push("public"); },
    async subscribeFrames(_:string, __:string, ___:unknown, consumer:{frame(image:Uint8Array):void}, signal:AbortSignal) {
      preview = {signal,frame:consumer.frame};
      return {pressure() {}};
    },
  } as unknown as ManagedBrowser;
  const authorizations = { returnNative() { calls.push("return-native"); } } as unknown as BrowserAuthorizations;
  const scope = {
    id:"auth-one", accountId:"account-one", expiresAt:Date.parse("9999-12-31T23:59:59.999Z"),
    current:async () => active,
    tabs:async () => [{id:"tab-one",title:"sensitive query title",url:origin+"/path?private=secret"}],
  };
  let closed: {code?:number; reason?:string} | undefined;
  const wire: Array<string | Uint8Array> = [];
  const viewer = new WorkbenchViewer(chrome,authorizations,async(path,_,guard) => {
    if (guard && !await guard()) return Response.json({}, {status:403});
    const action=path.split("/").at(-1)!;
    calls.push(action);
    return Response.json(action === "claim" ? {token:"lease-one"} : {ok:true});
  },()=>{},clock,()=>false,scope);
  const send = (message:unknown) => viewer.receive(JSON.stringify(message));
  const states = () => wire.filter(value=>typeof value==="string").map(value=>JSON.parse(value)).filter(value=>value.type==="state");
  const command = (id:number,op:string,generation:number,body:unknown) => send({
    type:"command",id,generation,path:"/accounts/account-one/tabs/tab-one/"+op,body,
  });
  const view = (generation:number) => send({type:"view",account:"account-one",tab:"tab-one",generation,width:640,height:480,scale:1});
  viewer.open({data:{viewer},send(value){wire.push(value);return 1;},close(code,reason){closed={code,reason};},getBufferedAmount:()=>0});
  try {
    await pause(12);
    expect(closed).toBeUndefined();
    expect(states().at(-1)?.workspace.tabs).toEqual([{id:"tab-one",accountId:"account-one",title:"授权页面",url:origin}]);
    view(1);
    await pause(12);
    expect(calls).toEqual(["private"]);
    command(1,"claim",1,{clientId:"fixture-client"});
    await pause(4);
    expect(calls).not.toContain("claim");
    preview!.frame(new Uint8Array([9]));
    await pause(4);
    send({type:"ack",generation:1});
    const offer = wire.filter(value=>typeof value==="string").map(value=>JSON.parse(value)).find(value=>value.type==="control");
    expect(offer).toMatchObject({ generation: 1, path: "/accounts/account-one/tabs/tab-one" });
    command(2,"claim",1,{clientId:"fixture-client", takeover:true});
    command(3,"input",1,{token:"lease-one",input:{type:"text",text:"premature"}});
    await pause(4);
    expect(calls).toEqual(["private"]);
    command(4,"takeover",1,{challenge:offer.challenge});
    command(5,"input",1,{token:"lease-one",input:{type:"text",text:"fixture"}});
    await pause(12);
    expect(calls).toEqual(["private","return-native","claim","input"]);
    origin = "https://popup.example.test";
    viewer.refreshAuthorization();
    await pause(12);
    expect(states().at(-1)).toMatchObject({viewRevision:1,workspace:{tabs:[{url:origin}]}});
    expect(preview!.signal.aborted).toBe(true);
    expect(calls).toContain("release");
    command(6,"input",1,{token:"lease-one",input:{type:"text",text:"stale"}});
    await pause(4);
    expect(calls.filter(call=>call==="input")).toHaveLength(1);
    active=false;
    viewer.refresh();
    await pause(4);
    expect(closed).toEqual({code:1008,reason:"authorization ended"});
  } finally {
    viewer.close();
  }
});

const installedChrome = process.env.MAO_TEST_CHROME;
const cdpChrome = process.env.MAO_ACCEPTANCE_CHROME ?? installedChrome;
if (cdpChrome && existsSync(cdpChrome)) {
  test("managed browser connects to a local CDP Chrome and detaches without closing it", { timeout: 40_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-browser-cdp-"));
    const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reserved") });
    const port = reservation.port;
    reservation.stop(true);
    const endpoint = `http://127.0.0.1:${port}`;
    const external = Bun.spawn([cdpChrome, "--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${port}`,
      `--user-data-dir=${join(root, "external-profile")}`, "--no-first-run", "--no-default-browser-check", "--headless=new", "about:blank"],
    { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
    let browser: ManagedBrowser | undefined;
    try {
      let available = false;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && !available) {
        try { available = (await fetch(endpoint + "/json/version")).ok; } catch {}
        if (!available) await pause(100);
      }
      expect(available).toBe(true);
      browser = new ManagedBrowser({ root: join(root, "managed"), driver: "rebrowser", connectUrl: endpoint });
      await enable(browser);
      expect(browser.status()).toMatchObject({ state: "ready", connectedToLocalChrome: true, driver: "rebrowser" });
      const account = browser.createAccount({ id: "attached", name: "Attached Chrome" });
      const tab = await browser.openTab(account.id, "about:blank");
      expect(await browser.observe(account.id, tab.id)).toMatchObject({ url: "about:blank", title: "about:blank" });
      await browser.close();
      browser = undefined;
      expect((await fetch(endpoint + "/json/version")).ok).toBe(true);
      expect(external.exitCode).toBeNull();
    } finally {
      await browser?.close();
      external.kill();
      await external.exited;
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

}

if (installedChrome && existsSync(installedChrome)) {
  // This case starts Chrome three times, with a fresh profile each time.
  test("real local Chrome probes its version, enforces a pin and prints with separate profiles", { timeout: 100_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-local-chrome-"));
    const restore = preserveEnv("MAO_CHROME_MAJOR", "MAO_CHROME_EXECUTABLE");
    const states: string[] = [];
    const browser = new ManagedBrowser({ root, onChanged: status => states.push(status.state) });
    const mismatch = new ManagedBrowser({ root: join(root, "mismatch") });
    try {
      delete process.env.MAO_CHROME_MAJOR;
      delete process.env.MAO_CHROME_EXECUTABLE;
      let discovered: string | undefined;
      try { discovered = locateChrome(); } catch {}
      if (discovered !== installedChrome) process.env.MAO_CHROME_EXECUTABLE = installedChrome;
      expect((await operatorPrintChrome({})).executable).toBe(installedChrome);
      await enable(browser);
      expect(states).not.toContain("installing");
      expect(existsSync(join(root, "probe", "Default"))).toBe(true);
      const version = browser.status().version!;
      expect(version).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
      await Bun.write(join(root, "local.html"), "<h1>Local</h1>");
      await printOperatorHtml(root, { html: "local.html", pdf: "local.pdf" }, { clock: new SystemClock() },
        () => {}, new AbortController().signal);
      expect(await Bun.file(join(root, "local.pdf")).slice(0, 5).text()).toBe("%PDF-");
      process.env.MAO_CHROME_MAJOR = String(Number.parseInt(version, 10) + 1);
      await enable(mismatch, "failed");
      expect(mismatch.status().error).toContain(version);
    } finally {
      restore();
      await Promise.all([browser.close(), mismatch.close()]);
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  test("real desktop authorization preserves active tabs, then returns the account to headless", { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-desktop-auth-"));
    const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/workspace") return html('<title>Workspace</title><input id="draft">');
      return html('<title>Local login</title><input id="name" aria-label="Account name">');
    } });
    const origin = site.url.origin;
    const browser = new ManagedBrowser({ root, executable: installedChrome, allowLoopback: true });
    try {
      await enable(browser);
      if (!browser.hasNativeDesktop()) return;
      const account = browser.createAccount({ name: "Local account" });
      const url = origin + "/login";
      const entry = { url, current: async () => true };
      const regular = await browser.openTab(account.id, origin + "/workspace", "work");
      const target = await browser.incarnation(account.id, regular.id);
      const tab = await browser.openAuthorizationEntry(account.id, url, "authorization");
      const original = await browser.incarnation(account.id, tab.id);
      await expect(browser.focusAuthorization(account.id, tab.id, "handoff", entry)).rejects.toMatchObject({
        code: "BROWSER_NATIVE_AUTHORIZATION_DEFERRED",
      });
      expect(await browser.incarnation(account.id, regular.id)).toBe(target);
      expect(await browser.incarnation(account.id, tab.id)).toBe(original);
      await browser.closeTab(account.id, regular.id);
      expect(await browser.focusAuthorization(account.id, tab.id, "handoff", entry)).toBe(true);
      expect(await browser.hasNativeHandoff(account.id, "handoff")).toBe(true);
      expect(await browser.canFocusAuthorization(account.id, tab.id)).toBe(true);

      browser.returnAuthorization(account.id, "handoff");
      await browser.closeTab(account.id, tab.id);
      const ordinary = await browser.openTab(account.id, origin + "/workspace", "after");
      expect(await browser.canFocusAuthorization(account.id, ordinary.id)).toBe(false);

      await browser.closeTab(account.id, ordinary.id);
      const edited = await browser.openAuthorizationEntry(account.id, url, "edited");
      const editedTarget = await browser.incarnation(account.id, edited.id);
      const lease = await browser.claim(account.id, edited.id, { kind: "agent", id: "fixture", origins: [origin] });
      await browser.perform(account.id, edited.id, lease.token, { type: "waitFor", selector: "#name" });
      await browser.perform(account.id, edited.id, lease.token, { type: "fill", selector: "#name", text: "draft name" });
      browser.release(account.id, edited.id, lease.token);
      await expect(browser.focusAuthorization(account.id, edited.id, "handoff", entry)).rejects.toMatchObject({
        code: "BROWSER_NATIVE_AUTHORIZATION_DEFERRED",
      });
      expect(await browser.incarnation(account.id, edited.id)).toBe(editedTarget);
    } finally {
      await browser.close();
      site.stop();
    }
  });

  test("real Chrome closes only authorization tabs even when a site confirmation is pending", {timeout:25_000}, async () => {
    const root = mkdtempSync(join(tmpdir(),"mao-browser-cancel-"));
    const browser = new ManagedBrowser({root,executable:installedChrome,allowLoopback:true});
    let confirmed = 0;
    const site = Bun.serve({port:0,hostname:"127.0.0.1",fetch(request) {
      switch (new URL(request.url).pathname) {
        case "/login": return html(`<button id="popup" onclick="window.open('/popup','fixture-popup')">Open</button>`);
        case "/popup": return html(`<button id="confirm" onclick="if (confirm('Confirm a fixture action?')) fetch('/confirm')">Confirm</button>`);
        case "/confirm": confirmed++; return new Response("ok");
        default: return html('<p id="unrelated">Signed in</p>');
      }
    }});
    const origin = site.url.origin;
    const actor = {kind:"agent" as const,id:"fixture-operator",origins:[origin]};
    try {
      await enable(browser);
      const account = browser.createAccount({name:"Cancellation fixture"});
      const unrelated = await browser.openTab(account.id,origin+"/account");
      const login = await browser.openTab(account.id,origin+"/login","test-authorization");
      const lease = await browser.claim(account.id,login.id,actor);
      await browser.perform(account.id,login.id,lease.token,{type:"waitFor",selector:"#popup"});
      await browser.perform(account.id,login.id,lease.token,{type:"click",selector:"#popup"});
      const popup = (await browser.tabs(account.id)).find(tab => tab.openerId === login.id)!;
      expect(popup).toBeDefined();
      await browser.watchAuthorizationDialog(account.id,popup.id);
      const popupLease = await browser.claim(account.id,popup.id,actor);
      await browser.perform(account.id,popup.id,popupLease.token,{type:"waitFor",selector:"#confirm"});
      const click = browser.perform(account.id,popup.id,popupLease.token,{type:"click",selector:"#confirm"}).catch(() => undefined);
      for (let i = 0; i < 30 && !(await browser.currentDialog(account.id,popup.id)); i++) await pause(25);
      expect((await browser.currentDialog(account.id,popup.id))?.type).toBe("confirm");
      await browser.closeAuthorizationTabs(account.id,login.id,login.id);
      await click;
      expect((await browser.tabs(account.id)).map(tab => tab.id)).toEqual([unrelated.id]);
      expect((await browser.observe(account.id,unrelated.id,{origin,selector:"#unrelated"})).matches).toBe(true);
      expect(confirmed).toBe(0);
    } finally {
      await browser.close();
      site.stop();
      rmSync(root,{recursive:true,force:true});
    }
  });

  test("real Chrome projects a shared login tab, isolates profiles and fences prior input owners", { timeout: 35_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-browser-real-"));
    const settings = { root, executable: installedChrome, allowLoopback: true };
    let browser = new ManagedBrowser(settings);
    const site = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/login") return html(`<title>工厂演示登录</title>
          <label for="account">账号</label><input id="account" name="account">
          <label for="consent">同意授权</label><input id="consent" type="checkbox">
          <span id="tenant-name">默认机构</span><input id="tenant" type="radio" aria-labelledby="tenant-name" checked>
          <input id="private-field" type="password" value="private-fixture-value">
          <form onsubmit="document.getElementById('form-result').textContent='已提交'; return false">
            <input id="confirm" type="submit" value="确认授权">
          </form><span id="form-result"></span>
          <button id="identity" onclick="document.querySelector('#who').textContent='账号一'">显示账号</button><span id="who"></span>
          <button id="other" onclick="document.querySelector('#who').textContent='账号二'">切换账号</button>
          <button id="login" onclick="document.cookie='active=1; Max-Age=3600; Path=/';location.href='/dashboard?authorization=example'">登录</button>
          <button id="child" onclick="window.open('/popup','demo')">弹窗</button>`);
        if (path === "/popup") return html('<p id="popup">授权页面</p>');
        const signedIn = request.headers.get("cookie")?.includes("active=1");
        return html(signedIn ? '<p id="signedIn">已登录</p>' : '<p id="signedOut">未登录</p>');
      },
    });
    const origin = site.url.origin;
    const url = origin + "/login";
    try {
      await enable(browser);
      const a = browser.createAccount({ name: "账号一" });
      const b = browser.createAccount({ name: "账号二" });
      const tab = await browser.openTab(a.id, url, "login-slot");
      const owner = { kind: "agent" as const, id: "operator", origins: [origin] };
      const agent = await browser.claim(a.id, tab.id, owner);
      expect((await browser.perform(a.id, tab.id, agent.token, { type: "waitFor", selector: "#account" })).matches).toBe(true);
      const snapshot = await browser.perform(a.id, tab.id, agent.token, { type: "snapshot" });
      expect(snapshot.elements).toContainEqual({ tag: "button", label: "登录", selector: "#login" });
      expect(snapshot.elements).toContainEqual({ tag: "input", role: "checkbox", label: "同意授权", selector: "#consent", checked: false });
      expect(snapshot.elements).toContainEqual({ tag: "input", role: "radio", label: "默认机构", selector: "#tenant", checked: true });
      expect(snapshot.elements).toContainEqual({ tag: "input", role: "button", label: "确认授权", selector: "#confirm" });
      expect(JSON.stringify(snapshot)).not.toContain("private-fixture-value");
      const consent = {id:"consent",name:"同意授权",role:"checkbox"} as const;
      const offered = await browser.perform(a.id, tab.id, agent.token, {type:"cardControl",control:consent});
      expect(offered).toMatchObject({matches:true,checked:false});
      const activation = {type:"cardControl",control:{...consent,expectedChecked:offered.checked},documentId:offered.documentId,activate:true} as const;
      await browser.perform(a.id,tab.id,agent.token,activation);
      const stale = await browser.perform(a.id,tab.id,agent.token,activation).catch(error => error);
      expect(stale).toMatchObject({code:"BROWSER_ELEMENT_UNAVAILABLE"});
      expect(await browser.perform(a.id,tab.id,agent.token,{type:"cardControl",control:consent})).toMatchObject({checked:true});
      await browser.perform(a.id,tab.id,agent.token,{...activation,control:{...consent,expectedChecked:true}});
      expect(await browser.perform(a.id,tab.id,agent.token,{type:"cardControl",control:consent})).toMatchObject({checked:false});
      await browser.perform(a.id,tab.id,agent.token,{type:"cardControl",control:{id:"confirm",name:"确认授权",role:"button"},activate:true});
      expect((await browser.perform(a.id,tab.id,agent.token,{type:"read",selector:"#form-result"})).text).toBe("已提交");
      const identity={origin,pathPrefix:"/login",selector:"#who",exactText:true,text:"账号一"};
      await browser.watchLogin(a.id,tab.id,identity);
      let notified!:()=>void;
      let notification=new Promise<void>(resolve=>{notified=resolve;});
      const stopWatching=browser.subscribe(kind=>{if(kind==="document")notified();});
      try {
        await browser.perform(a.id,tab.id,agent.token,{type:"click",selector:"#other"});
        expect(await Promise.race([notification.then(()=>true),pause(4000).then(()=>false)])).toBe(true);
        expect((await browser.observe(a.id,tab.id,identity)).matches).toBe(false);
        notification=new Promise<void>(resolve=>{notified=resolve;});
        await browser.perform(a.id,tab.id,agent.token,{type:"click",selector:"#identity"});
        expect(await Promise.race([notification.then(()=>true),pause(4000).then(()=>false)])).toBe(true);
        expect((await browser.observe(a.id,tab.id,identity)).matches).toBe(true);
      } finally { stopWatching(); }
      await browser.perform(a.id, tab.id, agent.token, { type: "click", selector: "#child" });
      const children = await browser.tabs(a.id);
      expect(children.some(child => child.openerId === tab.id)).toBe(true);

      const human = await browser.claim(a.id, tab.id, { kind: "human", id: "browser-view" }, true);
      await expect(browser.perform(a.id, tab.id, agent.token, { type: "snapshot" })).rejects.toMatchObject({ code: "BROWSER_TAB_BUSY" });
      await browser.perform(a.id, tab.id, human.token, { type: "press", key: "Tab", selector: "#child" });
      await browser.perform(a.id, tab.id, human.token, { type: "fill", selector: "#account", text: "账号一" });
      await browser.input(a.id, tab.id, human.token, { type: "text", text: "同一个页面" });
      const frame = await browser.capture(a.id, tab.id, {width: 800, height: 450, scale: 2});
      const png = Buffer.from(frame.bytes);
      expect(png.subarray(1,4).toString("ascii")).toBe("PNG");
      expect([png.readUInt32BE(16),png.readUInt32BE(20)]).toEqual([1600,900]);
      const child = children.find(item => item.openerId === tab.id)!;
      const controller = new AbortController();
      const stream = await browser.screencast(a.id, tab.id, {width:800, height:450, scale:2}, controller.signal);
      const reader = stream.getReader();
      const packet = Buffer.from((await reader.read()).value!);
      expect(packet.readUInt32BE(0)).toBe(packet.length - 4);
      expect(packet.readUInt16BE(4)).toBe(0xffd8);
      // A separate viewer can disconnect without releasing the input owner's tab.
      await reader.cancel();
      controller.abort();
      await browser.closeTab(a.id, child.id);
      await expect(browser.openTab(a.id, undefined, child.id, true)).rejects.toMatchObject({code:"BROWSER_TAB_MISSING"});
      expect((await browser.tabs(a.id)).map(item => item.id)).not.toContain(child.id);
      await browser.perform(a.id, tab.id, human.token, { type: "click", selector: "#login" });
      browser.release(a.id, tab.id, human.token);

      const resumed = await browser.claim(a.id, tab.id, owner);
      expect((await browser.perform(a.id, tab.id, resumed.token, { type: "waitFor", selector: "#signedIn" })).matches).toBe(true);
      const status = await browser.observe(a.id, tab.id, { origin, pathPrefix: "/dashboard", selector: "#signedIn", text: "已登录" });
      expect(status).toMatchObject({ url: origin + "/dashboard", matches: true });
      await expect(browser.perform(a.id, tab.id, resumed.token, { type: "navigate", url: "https://example.com/" })).rejects.toMatchObject({ code: "BROWSER_ORIGIN_NOT_GRANTED" });

      const visual = await browser.visualSource(a.id, tab.id, origin, async () => true);
      const privateView = new AbortController();
      const peerView = new AbortController();
      await browser.beginAuthorizationProjection(a.id, tab.id, "scoped-view", privateView.signal, "authorization-a");
      await browser.beginAuthorizationProjection(a.id, tab.id, "scoped-peer", peerView.signal, "authorization-a");
      await expect(browser.beginAuthorizationProjection(a.id, tab.id, "other-view", peerView.signal, "authorization-b"))
        .rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await expect(visual.check()).rejects.toMatchObject({code:"BROWSER_VISUAL_ACCESS_ENDED"});
      await expect(browser.capture(a.id, tab.id)).rejects.toMatchObject({code:"BROWSER_VISUAL_ACCESS_ENDED"});
      await expect(browser.claim(a.id, tab.id, owner)).rejects.toMatchObject({code:"BROWSER_VISUAL_ACCESS_ENDED"});
      await expect(browser.perform(a.id, tab.id, resumed.token, {type:"snapshot"})).rejects.toMatchObject({code:"BROWSER_VISUAL_ACCESS_ENDED"});
      expect((await browser.observe(a.id,tab.id,{origin,selector:"#signedIn"})).matches).toBe(true);
      const scopedLease = await browser.claim(a.id,tab.id,{kind:"human",id:"scoped-owner"},true,"scoped-view");
      await expect(browser.claim(a.id,tab.id,{kind:"human",id:"scoped-owner"},true,"scoped-peer"))
        .rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await expect(browser.input(a.id,tab.id,scopedLease.token,{type:"text",text:"fixture"},async()=>false,"scoped-view"))
        .rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      let firstFrame!: (image:Uint8Array) => void;
      const firstPicture = new Promise<Uint8Array>(resolve => { firstFrame = resolve; });
      let latestFirstImage: Uint8Array | undefined;
      await browser.subscribeFrames(a.id,tab.id,{width:800,height:450,scale:1},
        {frame(image) { latestFirstImage=image; firstFrame(image); },ended() {}},privateView.signal,"scoped-view");
      const firstImage = await Promise.race([firstPicture,pause(8000).then(() => undefined)]);
      expect(firstImage?.length).toBeGreaterThan(100);
      let secondImage: Uint8Array | undefined;
      let matchingFirstImage: Uint8Array | undefined;
      let peerEnded = false;
      await browser.subscribeFrames(a.id,tab.id,{width:480,height:720,scale:2},
        {frame(image) {
          if (!secondImage) { secondImage=image; matchingFirstImage=latestFirstImage; }
        },ended() { peerEnded=true; }},peerView.signal,"scoped-peer");
      expect(secondImage?.length).toBeGreaterThan(100);
      expect(secondImage).toEqual(matchingFirstImage);
      privateView.abort();
      browser.endAuthorizationProjection(a.id,tab.id,"scoped-view");
      expect(peerEnded).toBe(false);
      await expect(visual.check()).rejects.toMatchObject({code:"BROWSER_VISUAL_ACCESS_ENDED"});
      await browser.claim(a.id,tab.id,{kind:"human",id:"scoped-peer"},true,"scoped-peer");
      peerView.abort();
      browser.endAuthorizationProjection(a.id,tab.id,"scoped-peer");
      await visual.check();

      const unrelated = await browser.openTab(b.id, origin + "/dashboard");
      const other = await browser.claim(b.id, unrelated.id, owner);
      expect((await browser.perform(b.id, unrelated.id, other.token, { type: "waitFor", selector: "#signedOut" })).matches).toBe(true);

      await browser.close();
      browser = new ManagedBrowser(settings);
      await enable(browser);
      const restored = await browser.openTab(a.id, undefined, tab.id);
      expect(restored.id).toBe(tab.id);
      const renewed = await browser.claim(a.id, tab.id, owner);
      expect((await browser.perform(a.id, tab.id, renewed.token, { type: "waitFor", selector: "#signedIn" })).matches).toBe(true);
    } finally {
      await browser.close();
      site.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("real Chrome reports a normal headed fingerprint from the configured version", { timeout: 45_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-browser-fingerprint-"));
    const site = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request) {
        if (new URL(request.url).pathname !== "/fingerprint") return new Response("missing", { status: 404 });
        return html(`<title>fingerprint</title><pre id="fp"></pre><script>
          const read=()=>{
            const fp={
              ua:navigator.userAgent, webdriver:navigator.webdriver, plugins:navigator.plugins.length,
              screen:{width:screen.width,height:screen.height,availWidth:screen.availWidth,availHeight:screen.availHeight},
              outer:{width:outerWidth,height:outerHeight}, inner:{width:innerWidth,height:innerHeight},
              chromeType:typeof window.chrome
            };
            document.getElementById("fp").textContent=JSON.stringify(fp);
          };
          read();
          setInterval(read,100);
        </script>`);
      },
    });
    const origin = site.url.origin;
    const browser = new ManagedBrowser({ root, executable: installedChrome, allowLoopback: true });
    try {
      await enable(browser);
      const account = browser.createAccount({ name: "fingerprint" });
      const tab = await browser.openAuthorizationEntry(account.id, origin + "/fingerprint", "fingerprint-tab");
      await browser.focusAuthorization(account.id, tab.id, tab.id, { url: origin + "/fingerprint", current: async () => true });
      browser.returnAuthorization(account.id, tab.id);
      const lease = await browser.claim(account.id, tab.id, { kind: "agent", id: "fingerprint", origins: [origin] });
      await browser.perform(account.id, tab.id, lease.token, { type: "waitFor", selector: "#fp" });
      const text = (await browser.perform(account.id, tab.id, lease.token, { type: "read", selector: "#fp" })).text ?? "";
      const fp = JSON.parse(text) as {
        ua: string; webdriver: boolean; plugins: number;
        screen: { width: number; height: number }; outer: { width: number; height: number }; inner: { width: number; height: number };
        chromeType: string;
      };
      const version = browser.status().version!;
      const major = Number.parseInt(version.split(".")[0], 10);
      const expectedRelease = major >= 110 ? major + ".0.0.0" : version;
      expect(fp.webdriver).toBe(false);
      expect(fp.ua).not.toContain("Headless");
      expect(fp.ua).toContain("Chrome/" + expectedRelease);
      expect(fp.screen.width).toBeGreaterThanOrEqual(fp.outer.width);
      expect(fp.screen.height).toBeGreaterThanOrEqual(fp.outer.height);
      expect(fp.outer.width).toBeGreaterThanOrEqual(fp.inner.width);
      expect(fp.outer.height).toBeGreaterThanOrEqual(fp.inner.height);
      expect(fp.inner.width).toBeGreaterThan(0);
      expect(fp.inner.height).toBeGreaterThan(0);
      expect(fp.plugins).toBeGreaterThan(0);
      expect(fp.chromeType).toBe("object");

      // The hosted workbench panel can be wider than the Chrome window. Its viewport
      // must stay inside the real window so a page never sees inner > outer.
      const shot = await browser.capture(account.id, tab.id, { width: 4000, height: 3000, scale: 1.25 });
      await pause(250);
      const after = JSON.parse((await browser.perform(account.id, tab.id, lease.token, { type: "read", selector: "#fp" })).text ?? "") as {
        outer: { width: number; height: number }; inner: { width: number; height: number };
      };
      expect(after.outer.width).toBeGreaterThan(0);
      expect(after.outer.height).toBeGreaterThan(0);
      expect(after.inner.width).toBeLessThanOrEqual(after.outer.width);
      expect(after.inner.height).toBeLessThanOrEqual(after.outer.height);
      expect(shot.width).toBeLessThanOrEqual(after.outer.width);
      expect(shot.height).toBeLessThanOrEqual(after.outer.height);
    } finally {
      await browser.close();
      site.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

if (process.env.MAO_TEST_ZHIHU === "1") {
  test("real Chrome opens the Zhihu question page as normal content", { timeout: 120_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-browser-zhihu-"));
    const browser = new ManagedBrowser({
      root, allowLoopback: true,
      ...(installedChrome ? { executable: installedChrome } : {}),
    });
    const observer = new AbortController();
    try {
      await enable(browser);
      const account = browser.createAccount({ name: "zhihu-compat" });
      const tab = await browser.openTab(account.id, "about:blank", "zhihu-compat");
      await browser.watchLogin(account.id, tab.id, { origin: "https://www.zhihu.com", selector: "h1.QuestionHeader-title" }, observer.signal);
      // Match the full-width hosted workbench rather than a small viewport.
      await browser.capture(account.id, tab.id, { width: 2684, height: 819, scale: 1.25 });
      const lease = await browser.claim(account.id, tab.id, { kind: "human", id: "zhihu-compat" }, true);
      await browser.perform(account.id, tab.id, lease.token, {
        type: "navigate", url: "https://www.zhihu.com/question/2111377470825787462",
      });
      let title = "";
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const observed = await browser.observe(account.id, tab.id);
        title = observed.title;
        if (title.includes("知乎")) break;
        await pause(250);
      }
      await pause(1_000);
      const body = (await browser.perform(account.id, tab.id, lease.token, { type: "read", selector: "body" })).text ?? "";
      const shot = await browser.capture(account.id, tab.id, { width: 1280, height: 800, scale: 1 });
      await Bun.write(join(import.meta.dir, "..", "..", "output", "zhihu-compat.png"), shot.bytes);
      expect(title.length).toBeGreaterThan(20);
      expect(title).toContain("知乎");
      expect(body).not.toContain("请求存在异常");
      expect(body).not.toContain("\"code\":40362");
      expect(["关注者", "写回答", "关注问题"].some(marker => body.includes(marker))).toBe(true);
    } finally {
      observer.abort();
      await browser.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

async function enable(browser: ManagedBrowser, expected: "ready" | "failed" = "ready") {
  // ChromeSession allows 20s for the host handshake and 5s for the socket.
  // Observe the actual outcome, including failures during a cold start.
  browser.setEnabled(true);
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error("Chrome startup did not settle within 30s: " + JSON.stringify(browser.status())));
    }, 30_000);
    const check = (kind: string) => {
      if (kind !== "status" || ["starting", "installing"].includes(browser.status().state)) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve();
    };
    const unsubscribe = browser.subscribe(check);
    check("status");
  });
  expect(browser.status()).toMatchObject({ enabled: true, state: expected });
}

function html(body: string) {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
}

if (cdpChrome) {
  test("Chrome keeps a disconnected workbench paused until explicit handback and fences two viewers", { timeout: 45_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-browser-handoff-"));
    const browser = new ManagedBrowser({ root, executable: cdpChrome, allowLoopback: true });
    const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () =>
      new Response("<title>Target</title><input autofocus>", {headers:{"content-type":"text/html"}}) });
    try {
      await enable(browser);
      const account = browser.createAccount({ name: "Work" });
      const tab = await browser.openTab(account.id, site.url.origin);
      const owner = { kind:"agent" as const, id:"worker", origins:[site.url.origin] };
      const agent = await browser.claim(account.id, tab.id, owner);
      const live = async () => true;
      const first = await browser.claim(account.id, tab.id, {kind:"human", id:"first"}, true, undefined, live);
      await expect(browser.navigate(account.id, tab.id, site.url.origin, agent.token)).rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await expect(browser.claim(account.id, tab.id, {kind:"human", id:"second"}, true, undefined, live))
        .rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await browser.input(account.id, tab.id, first.token, {type:"key", action:"down",key:"Shift",code:"ShiftLeft",keyCode:16});
      await browser.finishControl(account.id, tab.id, first.token, "pause");
      expect(browser.controlStatus(account.id, tab.id)).toBe("paused");
      await expect(browser.claim(account.id, tab.id, owner)).rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      const restored = new ManagedBrowser({ root, executable: cdpChrome, allowLoopback: true });
      await expect(restored.claim(account.id, tab.id, owner)).rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await restored.close();
      const second = await browser.claim(account.id, tab.id, {kind:"human", id:"second"}, true, undefined, live);
      expect(second.token).not.toBe(first.token);
      await expect(browser.finishControl(account.id, tab.id, first.token, "handback", live)).rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await expect(browser.finishControl(account.id, tab.id, second.token, "handback", async () => false)).rejects.toMatchObject({code:"BROWSER_TAB_BUSY"});
      await browser.finishControl(account.id, tab.id, second.token, "handback", live);
      const resumed = await browser.claim(account.id, tab.id, owner);
      expect(resumed.token).not.toBe(agent.token);
      expect(browser.controlStatus(account.id, tab.id)).toBe("agent");
    } finally {
      await browser.close();
      await site.stop(true);
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}

test("workbench leases require explicit current challenges even for a blocking dialog or file staging", async () => {
  const clock = new FakeClock();
  const calls:string[] = [];
  const wire:any[] = [];
  let dialog:string|undefined = "dialog-1";
  const chrome = {
    status: () => ({ enabled:true,state:"ready" }),
    openTab: async () => {},
    workspaceTabs: async () => ({tabs:[{id:"tab",accountId:"account"}],defaultAccountId:"account"}),
    async currentDialog() { return dialog && { id:dialog, type:"alert", message:"test" }; },
    async claim() { calls.push("claim"); return { token:"lease" }; },
    async respondToDialog(_:string, __:string, id:string, ___:boolean, ____:unknown, guard:()=>Promise<boolean>) {
      if (!await guard()) throw new Error("stale");
      calls.push(id);
      dialog = undefined;
    },
    checkHumanControl() {},
    async finishControl(_:string, __:string, ___:string, mode:string) { calls.push(mode); },
    async subscribeFrames(_:string, __:string, viewport:unknown, consumer:{frame(image:Uint8Array):void}) {
      expect(viewport).toBeUndefined();
      consumer.frame(new Uint8Array([1]));
      return {pressure(){}};
    },
  } as unknown as ManagedBrowser;
  const viewer = new WorkbenchViewer(chrome, {} as BrowserAuthorizations, async path => {
    calls.push(path.split("/").at(-1)!);
    return Response.json({ok:true});
  }, () => {}, clock, () => true);
  viewer.open({data:{viewer},send(value){if (typeof value==="string") wire.push(JSON.parse(value));return 1;},close(){},getBufferedAmount:()=>0});
  const send = (value:unknown) => viewer.receive(JSON.stringify(value));
  const command = (id:number, op:string, body:unknown, generation=1) => send({ type:"command", generation, id, path:"/accounts/account/tabs/tab/"+op, body });
  try {
    send({type:"watch",workspace:true});
    send({type:"view",account:"account",tab:"tab",generation:1,width:640,height:480,scale:1});
    await pause(12);
    const offer = wire.find(message => message.type === "control");
    expect(offer.dialog).toBe("dialog-1");
    command(1,"file-upload",{phase:"start",token:"lease"});
    command(2,"dialog",{dialogId:"dialog-1",accept:true});
    command(3,"takeover",{challenge:"other",dialogId:"dialog-1"});
    command(4,"takeover",{challenge:offer.challenge,dialogId:"old"});
    await pause(5);
    expect(calls).toEqual([]);
    command(5,"takeover",{challenge:offer.challenge,dialogId:"dialog-1"});
    command(6,"dialog",{dialogId:"dialog-1",accept:true,token:"lease"});
    await pause(5);
    expect(calls).toEqual(["claim","dialog-1"]);
    viewer.refresh();
    await pause(10);
    send({type:"ack",generation:1});
    command(7,"file-upload",{phase:"start",token:"lease"},0);
    command(8,"file-upload",{phase:"start",token:"lease"});
    command(8,"file-upload",{phase:"start",token:"lease"});
    await pause(5);
    expect(calls).toEqual(["claim","dialog-1","file-upload"]);
    clock.advance(31);
    command(9,"input",{token:"lease"});
    command(10,"heartbeat",{token:"lease"});
    await pause(5);
    expect(calls).not.toContain("input");
    send({type:"hide"});
    await pause(5);
    expect(calls.at(-1)).toBe("pause");
  } finally { viewer.close(); }
});
