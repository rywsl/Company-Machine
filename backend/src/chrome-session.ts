import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { ensureBrowserDriver } from "./browser-driver";
import type { BrowserDriver } from "./browser-runtime";
import { FactoryError } from "./legacy/errors";
import { randomUuid, type Clock } from "./legacy/foundation";
import { pinnedChromeMajor } from "./chrome-locate";

type Command = {
  resolve(value: any): void;
  reject(reason: Error): void;
  timer: ReturnType<typeof setTimeout>;
  blockedByDialog?: string;
};
export type ChromeTarget = { targetId: string; type: string; url: string; title: string; openerId?: string };
export type ChromeDialogType = "alert" | "confirm" | "prompt" | "beforeunload";
export type ChromeDialog = {id:string; type:ChromeDialogType; origin:string; message:string};

const disconnected = () => new FactoryError("BROWSER_DISCONNECTED", "Chrome 会话已断开");
const startupFailed = () => new FactoryError("BROWSER_START_FAILED", "无法启动 Chrome，请检查宿主运行环境");
const desktopUnavailable = () => new FactoryError("BROWSER_NATIVE_DESKTOP_UNAVAILABLE", "当前运行环境无法打开此 Chrome 桌面标签页");
const dialogPending = () => new FactoryError("BROWSER_NATIVE_DIALOG_PENDING", "请先在 Chrome 窗口处理当前对话框");
const modalSafeCommands = new Set(["Page.enable", "Page.disable", "Page.handleJavaScriptDialog", "Page.stopScreencast", "Page.screencastFrameAck"]);
const dialogTypes = new Set<unknown>(["alert", "confirm", "prompt", "beforeunload"]);

export const pause = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

export class ChromeSession {
  private counter = 0;
  private readonly commands = new Map<number, Command>();
  private readonly views = new Map<string, { frame(data: string, sequence: number): void; close(): void }>();

  private readonly events = new Set<(method: string, params: Record<string, any>, session?: string) => void>();
  private readonly labels = new Map<string, string>();
  private readonly dialogs = new Map<string, ChromeDialog>();

  static desktopAvailable(): boolean {
    // Real Chrome is launched headed whenever the host is a desktop. A headed launch that
    // fails is retried headless by ManagedBrowser, so a conservative session probe here
    // would incorrectly downgrade ordinary Windows/macOS installs.
    if (process.platform === "win32" || process.platform === "darwin") return true;
    return process.platform === "linux" && Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  }

  onEvent(listener: (method: string, params: Record<string, any>, session?: string) => void) {
    this.events.add(listener);
    return () => { this.events.delete(listener); };
  }

  subscribe(listener: (method: string, params: Record<string, any>, session?: string) => void) {
    return this.onEvent(listener);
  }

  labelSession(session: string, tabId: string) { this.labels.set(session, tabId); }
  dialog(tabId: string): ChromeDialogType | undefined { return this.dialogs.get(tabId)?.type; }
  dialogInfo(tabId: string): ChromeDialog | undefined { return this.dialogs.get(tabId); }
  clearDialog(tabId: string): void { this.dialogs.delete(tabId); }

  private handleDialog(method: string, tabId: string | undefined, params?: Record<string,unknown>) {
    if (!tabId) return;
    if (method === "Page.javascriptDialogClosed") this.dialogs.delete(tabId);
    if (method !== "Page.javascriptDialogOpening" || !dialogTypes.has(params?.type) || this.dialogs.has(tabId)) return;
    const url = typeof params?.url === "string" && URL.canParse(params.url) ? new URL(params.url) : undefined;
    this.dialogs.set(tabId, {id:randomUuid(),type:params!.type as ChromeDialogType,
      origin:url && ["http:", "https:"].includes(url.protocol) ? url.origin : "",
      message:typeof params?.message === "string" ? params.message.slice(0,4096) : ""});
    for (const [id, command] of this.commands) {
      if (command.blockedByDialog !== tabId) continue;
      this.commands.delete(id);
      clearTimeout(command.timer);
      command.reject(dialogPending());
    }
  }

  private constructor(private readonly child: ReturnType<typeof Bun.spawn>, private readonly socket: WebSocket, private clock: Clock,
    readonly native: boolean, readonly version: string, private readonly chromePid?: number,
    private readonly ownsBrowser = true) {
    socket.addEventListener("message", (message: MessageEvent) => {
      if (typeof message.data !== "string") return;
      const data = JSON.parse(message.data);
      if (data.method === "Page.screencastFrame") {
        this.views.get(data.sessionId)?.frame(data.params.data, data.params.sessionId);
        return;
      }
      if (data.method === "Target.detachedFromTarget") {
        this.views.get(data.params.sessionId)?.close();
        this.labels.delete(data.params.sessionId);
      }
      if (data.method) {
        this.handleDialog(data.method, this.labels.get(data.sessionId), data.params);
        for (const listener of this.events) listener(data.method, data.params, data.sessionId);
      }
      const command = this.commands.get(data.id);
      if (!command) return;
      this.commands.delete(data.id);
      clearTimeout(command.timer);
      if (data.error) command.reject(new FactoryError("BROWSER_ACTION_FAILED", "Chrome 无法执行此操作"));
      else command.resolve(data.result);
    });
    socket.addEventListener("close", () => {
      for (const command of this.commands.values()) {
        clearTimeout(command.timer);
        command.reject(disconnected());
      }
      this.commands.clear();
      this.dialogs.clear();
      for (const view of this.views.values()) view.close();
      for (const listener of this.events) listener("disconnected", {});
      this.events.clear();
    });
  }

  static async start(executable: string | undefined, profile: string, clock: Clock,
    options: { native?: boolean; pinnedMajor?: number; offline?: boolean; signal?: AbortSignal;
      driver?: BrowserDriver; cloakRoot?: string; connectUrl?: string } = {}): Promise<ChromeSession> {
    const host = browserHostPath();
    options.signal?.throwIfAborted();
    const driver = options.driver ?? "rebrowser";
    if (options.connectUrl && driver !== "rebrowser") {
      throw new FactoryError("BROWSER_RUNTIME_CONFIG_CONFLICT", "本机 Chrome CDP 连接只能与 rebrowser 驱动同时使用");
    }
    await ensureBrowserDriver(resolve(dirname(host), "../.."), { driver, cloakRoot: options.cloakRoot });
    options.signal?.throwIfAborted();
    if (!options.connectUrl) await mkdir(profile, { recursive: true, mode: 0o700 });
    const native = options.native !== false;
    const pinnedMajor = options.pinnedMajor ?? pinnedChromeMajor();
    const child = Bun.spawn([process.execPath, "--no-install", host,
      "--executable", executable ?? "--unset--", "--profile", profile, "--pinned-major", String(pinnedMajor ?? "auto"),
      "--driver", driver, "--cloak-root", options.cloakRoot ?? "--unset--", "--connect-url", options.connectUrl ?? "--unset--",
      ...(native ? [] : ["--headless"]), ...(options.offline ? ["--offline"] : [])],
    { stdout: "pipe", stderr: "pipe", stdin: "pipe" });
    let socket: WebSocket | undefined;
    try {
      const hello = await hostHello(child, clock);
      if (hello.error) throw new FactoryError("BROWSER_START_FAILED", hello.error);
      socket = new WebSocket(hello.endpoint);
      const connection = socket;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(startupFailed()), 5_000);
        connection.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
        connection.addEventListener("error", () => { clearTimeout(timer); reject(startupFailed()); }, { once: true });
      });
      const browser = new ChromeSession(child, socket, clock, native, hello.version, hello.pid, !hello.external);
      return browser;
    } catch (error) {
      socket?.close();
      // The host owns Chrome. Let it abort a pending launch and release the
      // profile before terminating the host itself, including on Windows.
      try { child.stdin?.end(); } catch {
        // A failed launch can close the control pipe before the parent sees its error.
      }
      await Promise.race([child.exited, pause(1_800)]);
      if (child.exitCode === null) child.kill();
      await child.exited;
      throw error;
    }
  }

  get alive(): boolean {
    return this.child.exitCode === null && this.socket.readyState === WebSocket.OPEN;
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, tabId?: string, timeoutMs = 12_000): Promise<T> {
    if (!this.alive) return Promise.reject(disconnected());
    const blockedByDialog = sessionId && !modalSafeCommands.has(method) ? this.labels.get(sessionId) : undefined;
    if (blockedByDialog && this.dialogs.has(blockedByDialog)) return Promise.reject(dialogPending());
    const id = ++this.counter;
    const started = this.clock.monotonic();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.commands.delete(id);
        const detail = {method, elapsedMs: Math.round((this.clock.monotonic() - started) * 1000),
          tabId: tabId ?? (sessionId ? this.labels.get(sessionId) : undefined)};
        console.error("Chrome command timed out", detail);
        reject(new FactoryError("BROWSER_ACTION_TIMEOUT", "Chrome 操作超时", detail));
      }, Math.max(100, Math.min(120_000, Number.isFinite(timeoutMs) ? timeoutMs : 12_000)));
      this.commands.set(id, { resolve, reject, timer, blockedByDialog });
      try {
        this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch {
        this.commands.delete(id);
        clearTimeout(timer);
        reject(disconnected());
      }
    });
  }

  sendCdp<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 12_000): Promise<T> {
    return this.send<T>(method, params, sessionId, undefined, timeoutMs);
  }

  async targets(tabId?:string): Promise<ChromeTarget[]> {
    return (await this.send<{ targetInfos: ChromeTarget[] }>("Target.getTargets",{},undefined,tabId)).targetInfos.filter(target => target.type === "page");
  }

  async focusNative(targetId: string): Promise<void> {
    if (!this.native) throw desktopUnavailable();
    const {windowId, bounds} = await this.windowForTarget(targetId);
    if (bounds.windowState === "minimized") {
      await this.send("Browser.setWindowBounds", {windowId, bounds: {windowState: "normal"}});
    }
    await this.send("Target.activateTarget", {targetId});
    if (process.platform === "win32" && this.ownsBrowser) {
      const powershell = Bun.which("powershell.exe");
      if (!powershell) return;
      const command = "(New-Object -ComObject WScript.Shell).AppActivate(" + (this.chromePid ?? this.child.pid) + ") | Out-Null";
      const activate = Bun.spawn([powershell, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", command],
        {stdout: "ignore", stderr: "ignore", timeout: 2500});
      await activate.exited;
    }
  }

  private windowForTarget(targetId: string) {
    return this.send<{windowId: number; bounds: {windowState?: string}}>("Browser.getWindowForTarget", {targetId});
  }

  async screencast(targetId: string, signal: AbortSignal, encoding: {quality:number; everyNthFrame:number; maxWidth?:number; maxHeight?:number} = {quality:92,everyNthFrame:1}, tabId?:string, activate = true): Promise<ReadableStream<Uint8Array>> {
    signal.throwIfAborted();
    const { sessionId } = await this.send<{sessionId: string}>("Target.attachToTarget", {targetId, flatten:true});
    this.labelSession(sessionId,tabId ?? targetId);
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let latest: string | undefined;
    let closed = false;
    const finish = (notifyReader: boolean) => {
      if (closed) return;
      closed = true;
      latest = undefined;
      signal.removeEventListener("abort", close);
      this.views.delete(sessionId);
      if (notifyReader) controller.close();
      void this.send("Target.detachFromTarget", {sessionId}).catch(() => undefined);
    };
    const close = () => finish(true);
    const flush = () => {
      if (!latest || (controller.desiredSize ?? 0) <= 0 || closed) return;
      // Each JPEG is preceded by its four-byte big-endian length. Never queue a history of missed frames.
      const size = Buffer.byteLength(latest, "base64");
      const packet = Buffer.alloc(4 + size);
      packet.writeUInt32BE(size);
      packet.write(latest, 4, size, "base64");
      latest = undefined;
      controller.enqueue(packet);
    };
    const stream = new ReadableStream<Uint8Array>({
      start(value) { controller = value; },
      pull: flush,
      cancel: () => finish(false),
    });
    this.views.set(sessionId, {close, frame: (data, sequence) => {
      latest = data;
      flush();
      void this.send("Page.screencastFrameAck", {sessionId:sequence}, sessionId).catch(close);
    }});
    signal.addEventListener("abort", close, {once:true});
    try {
      signal.throwIfAborted();
      if (activate) await this.send("Page.bringToFront", {}, sessionId);
      await this.send("Page.startScreencast", {format:"jpeg", ...encoding}, sessionId);
      return stream;
    } catch (error) {
      close();
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.child.exitCode === null) {
      try { this.child.stdin?.end(); } catch {
        // The host may have closed stdin while Chrome was already exiting.
      }
      await Promise.race([this.child.exited, pause(1_800)]);
    }
    if (this.alive && this.ownsBrowser) {
      await Promise.race([this.send("Browser.close").catch(() => undefined), pause(1_800)]);
    }
    if (this.child.exitCode === null) {
      await Promise.race([this.child.exited, pause(1_800)]);
      if (this.child.exitCode === null) {
        this.child.kill();
        await this.child.exited;
      }
    }
    this.socket.close();
  }
}

type BrowserHostHello = { endpoint: string; version: string; pid?: number; external?: boolean; error?: string };

function browserHostPath(): string {
  const candidates = [
    join(import.meta.dir, "browser-host.mjs"),
    join(import.meta.dir, "..", "src", "browser-host.mjs"),
    join(import.meta.dir, "..", "backend", "src", "browser-host.mjs"),
    join(import.meta.dir, "..", "..", "backend", "src", "browser-host.mjs"),
  ];
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0];
}

async function hostHello(child: ReturnType<typeof Bun.spawn>, clock: Clock): Promise<BrowserHostHello> {
  let stdout = "";
  let stderr = "";
  let stdoutEnded = false;
  const drain = async (stream: ReadableStream<Uint8Array>, receive: (text: string) => void, end: () => void) => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        receive(new TextDecoder().decode(value));
      }
    } catch {
      // The host pipe can close while the browser is being shut down.
    } finally {
      end();
    }
  };
  void drain(child.stdout, text => { stdout += text; }, () => { stdoutEnded = true; });
  void drain(child.stderr, text => { stderr = (stderr + text).slice(-4000); }, () => {});
  const deadline = clock.monotonic() + 20;
  while (clock.monotonic() < deadline) {
    const line = stdout.split(/\r?\n/).find(item => item.trim().startsWith("{"));
    if (line) {
      try {
        const hello = JSON.parse(line) as BrowserHostHello;
        if (typeof hello.endpoint === "string" || typeof hello.error === "string") return hello;
      } catch {
        // Keep waiting for a complete line.
      }
    }
    if (stdoutEnded || child.exitCode !== null) break;
    await clock.sleep(0.05);
  }
  throw new FactoryError("BROWSER_START_FAILED",
    stderr.trim() ? "无法启动 Google Chrome：" + stderr.trim().slice(0, 500) : "无法启动 Google Chrome");
}
