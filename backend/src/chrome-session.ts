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

  private constructor(private readonly child: ReturnType<typeof Bun.spawn>, private readonly socket: WebSocket) {
    socket.addEventListener("message", (message: MessageEvent) => {
      if (typeof message.data !== "string") return;
      const data = JSON.parse(message.data);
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
      return new ChromeSession(child, socket);
    } catch (error) {
      socket?.close();
      child.kill();
      throw error;
    }
  }

  get alive(): boolean {
    return this.child.exitCode === null && this.socket.readyState === WebSocket.OPEN;
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (!this.alive) return Promise.reject(disconnected());
    const id = ++this.counter;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.commands.delete(id);
        reject(new FactoryError("BROWSER_ACTION_TIMEOUT", "Chrome 操作超时", { method }));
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

  async targets(): Promise<ChromeTarget[]> {
    return (await this.send<{ targetInfos: ChromeTarget[] }>("Target.getTargets")).targetInfos.filter(target => target.type === "page");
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
