import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { FactoryError } from "./legacy/errors";
import { randomUuid, type Clock } from "./legacy/foundation";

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
    if (process.platform === "win32") {
      const powershell = Bun.which("powershell.exe");
      if (!powershell) return false;
      const probe = Bun.spawnSync([powershell, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command",
        "if ([Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -gt 0) { exit 0 }; exit 1"],
      { stderr: "ignore", timeout: 4000 });
      return probe.exitCode === 0;
    }
    if (process.platform === "darwin") {
      const manager = Bun.spawnSync(["/bin/launchctl", "managername"], { stderr: "ignore", timeout: 2000 });
      return manager.exitCode === 0 && new TextDecoder().decode(manager.stdout).trim() === "Aqua";
    }
    return process.platform === "linux" && Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  }

  onEvent(listener: (method: string, params: Record<string, any>, session?: string) => void) {
    this.events.add(listener);
    return () => { this.events.delete(listener); };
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

  private constructor(private readonly child: ReturnType<typeof Bun.spawn>, private readonly socket: WebSocket, private clock: Clock, readonly native: boolean) {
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

  static async start(executable: string, profile: string, clock: Clock, native = false): Promise<ChromeSession> {
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const portFile = join(profile, "DevToolsActivePort");
    await rm(portFile, { force: true });
    const mode = native ? ["--start-minimized", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] : ["--headless=new"];
    const child = Bun.spawn([executable, ...mode, "--window-size=1280,800",
      "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + profile,
      "--no-first-run", "--no-default-browser-check", "--disable-extensions", "about:blank"],
    { stdout: "ignore", stderr: "ignore" });
    let socket: WebSocket | undefined;
    try {
      const endpoint = await discoverEndpoint(portFile, child, clock);
      socket = new WebSocket(endpoint);
      const connection = socket;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(startupFailed()), 5_000);
        connection.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
        connection.addEventListener("error", () => { clearTimeout(timer); reject(startupFailed()); }, { once: true });
      });
      const browser = new ChromeSession(child, socket, clock, native);
      if (native) {
        const firstTab = (await browser.targets())[0];
        if (firstTab) {
          const {windowId} = await browser.windowForTarget(firstTab.targetId);
          await browser.send("Browser.setWindowBounds", {windowId, bounds: {windowState: "minimized"}});
        }
      }
      return browser;
    } catch (error) {
      socket?.close();
      child.kill();
      throw error;
    }
  }

  get alive(): boolean {
    return this.child.exitCode === null && this.socket.readyState === WebSocket.OPEN;
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, tabId?:string): Promise<T> {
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
      }, 12_000);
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
    if (process.platform === "win32") {
      const powershell = Bun.which("powershell.exe");
      if (!powershell) return;
      const command = "(New-Object -ComObject WScript.Shell).AppActivate(" + this.child.pid + ") | Out-Null";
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
    if (this.alive) {
      await Promise.race([this.send("Browser.close").catch(() => undefined), pause(1_800)]);
    }
    if (this.child.exitCode === null) {
      await Promise.race([this.child.exited, pause(1_800)]);
      if (this.child.exitCode === null) this.child.kill();
    }
    this.socket.close();
  }
}

async function discoverEndpoint(path: string, child: ReturnType<typeof Bun.spawn>, clock: Clock): Promise<string> {
  const deadline = clock.monotonic() + 12;
  while (clock.monotonic() < deadline && child.exitCode === null) {
    const info = await readFile(path, "utf8").catch(() => "");
    const [port, endpoint] = String(info).trim().split(/\r?\n/);
    if (/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535 && /^\/devtools\/browser\/[a-f0-9-]+$/i.test(endpoint ?? "")) {
      return `ws://127.0.0.1:${port}${endpoint}`;
    }
    await clock.sleep(0.075);
  }
  throw startupFailed();
}
