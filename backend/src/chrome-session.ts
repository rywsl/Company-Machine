import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { FactoryError } from "./legacy/errors";
import type { Clock } from "./legacy/foundation";

type Command = {
  resolve(value: any): void;
  reject(reason: Error): void;
  timer: ReturnType<typeof setTimeout>;
};
export type ChromeTarget = { targetId: string; type: string; url: string; title: string; openerId?: string };

const disconnected = () => new FactoryError("BROWSER_DISCONNECTED", "Chrome 会话已断开");
const startupFailed = () => new FactoryError("BROWSER_START_FAILED", "无法启动 Chrome，请检查宿主运行环境");

export const pause = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

export class ChromeSession {
  private counter = 0;
  private readonly commands = new Map<number, Command>();
  private readonly views = new Map<string, { frame(data: string, sequence: number): void; close(): void }>();

  private readonly events = new Set<(method: string, params: Record<string, any>, session?: string) => void>();
  private readonly labels = new Map<string, string>();

  onEvent(listener: (method: string, params: Record<string, any>, session?: string) => void) {
    this.events.add(listener);
    return () => { this.events.delete(listener); };
  }

  labelSession(session: string, tabId: string) { this.labels.set(session, tabId); }

  private constructor(private readonly child: ReturnType<typeof Bun.spawn>, private readonly socket: WebSocket, private clock: Clock) {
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
      if (data.method) for (const listener of this.events) listener(data.method, data.params, data.sessionId);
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
      for (const view of this.views.values()) view.close();
      for (const listener of this.events) listener("disconnected", {});
      this.events.clear();
    });
  }

  static async start(executable: string, profile: string, clock: Clock): Promise<ChromeSession> {
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const portFile = join(profile, "DevToolsActivePort");
    await rm(portFile, { force: true });
    const child = Bun.spawn([executable, "--headless=new", "--window-size=1280,800",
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
      return new ChromeSession(child, socket, clock);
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
      this.commands.set(id, { resolve, reject, timer });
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
