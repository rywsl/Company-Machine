import { randomUuid, type Clock } from "./legacy/foundation";
import type { ManagedBrowser } from "./managed-browser";
import type { BrowserAuthorizations, BrowserAuthorizationStatus } from "./browser-authorization";

export const workbenchSocketPath = /^\/api\/(?:v1|async)\/browser\/socket$/;
const protocol = "mao.browser.v1";
const safeId = /^[\w.:%-]{1,192}$/;
const safeCommand = /^\/(?:settings|retry|accounts\/[\w.:%-]+\/tabs(?:\/[\w.:%-]+\/(?:claim|release|input|navigate|close))?|authorizations\/[\w.:%-]+\/code)$/;
type Command = (path: string, data: unknown) => Promise<Response>;
type ReadAuthorization = () => Promise<BrowserAuthorizationStatus | undefined>;
type TicketAccess = { command: Command } | { readAuthorization: ReadAuthorization };
type BrowserViewer = Pick<WorkbenchViewer, "open" | "receive" | "refresh" | "close">;
export type ViewerSocket = {
  data: {viewer: BrowserViewer};
  send(data: string | Uint8Array, compress?: boolean): number;
  close(code?: number, reason?: string): void;
  getBufferedAmount(): number;
};
export type UpgradeServer = { upgrade(request: Request, options: {data: ViewerSocket["data"]; headers: Record<string,string>}): boolean };

export class WorkbenchSockets {
  private readonly tickets = new Map<string, {origin:string; expires:number; access:TicketAccess}>();
  private stopped=false;
  private readonly viewers = new Set<BrowserViewer>();
  private readonly unsubscribe: () => void;
  constructor(private chrome: ManagedBrowser, private auth: BrowserAuthorizations, private clock: Clock, private showWorkbench: () => boolean) {
    this.unsubscribe = chrome.subscribe(kind => { if (kind !== "document") this.changed(); });
  }

  ticket(origin: string, command: Command) {
    return this.issue(origin, { command });
  }
  authorizationTicket(origin: string, readAuthorization: ReadAuthorization) {
    return this.issue(origin, { readAuthorization });
  }
  private issue(origin: string, access: TicketAccess) {
    if (this.stopped) return undefined;
    const now = this.clock.monotonic();
    for (const [key, value] of this.tickets) if (value.expires <= now) this.tickets.delete(key);
    const ticket = randomUuid();
    this.tickets.set(ticket, {origin, access, expires:now + 20});
    return {ticket};
  }
  upgrade(request: Request, server: UpgradeServer) {
    const [version, token] = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map(value => value.trim());
    const ticket = this.tickets.get(token);
    if (version !== protocol || !ticket || ticket.expires <= this.clock.monotonic() ||
        request.headers.get("origin") !== ticket.origin || new URL(request.url).origin !== ticket.origin) return new Response(null,{status:403});
    this.tickets.delete(token);
    const remove = () => this.viewers.delete(viewer);
    const viewer: BrowserViewer = "readAuthorization" in ticket.access
      ? new AuthorizationStatusViewer(ticket.access.readAuthorization, remove)
      : new WorkbenchViewer(this.chrome, this.auth, ticket.access.command, remove, this.clock, this.showWorkbench);
    if (!server.upgrade(request,{data:{viewer}, headers:{"sec-websocket-protocol":protocol}})) return new Response(null,{status:400});
    this.viewers.add(viewer);
  }
  changed() { for (const viewer of this.viewers) viewer.refresh(); }
  close() {
    this.stopped=true;
    this.unsubscribe();
    this.tickets.clear();
    for (const viewer of this.viewers) viewer.close(true);
  }
}

class AuthorizationStatusViewer implements BrowserViewer {
  private socket?: ViewerSocket;
  private running = false;
  private pending = false;
  private last = "";

  constructor(private readStatus: ReadAuthorization, private remove: () => void) {}
  open(socket: ViewerSocket) {
    this.socket = socket;
    this.refresh();
  }
  receive() { this.close(true); }
  refresh() {
    this.pending = true;
    if (this.running || !this.socket) return;
    this.running = true;
    void (async () => {
      while (this.pending && this.socket) {
        this.pending = false;
        const status = await this.readStatus();
        if (!status) { this.close(true); return; }
        const frame = JSON.stringify({ type: "authorization_status", status });
        if (this.socket && frame !== this.last) {
          this.last = frame;
          if (!this.socket.send(frame)) { this.close(true); return; }
        }
      }
    })().catch(() => this.close(true)).finally(() => {
      this.running = false;
      if (this.pending && this.socket) this.refresh();
    });
  }
  close(notify = false) {
    const socket = this.socket;
    this.socket = undefined;
    this.remove();
    if (notify) socket?.close(1008, "authorization status only");
  }
}

export const viewerWebSocket = {
  idleTimeout: 0, sendPings: true, maxPayloadLength: 128 * 1024,
  backpressureLimit: 8 * 1024 * 1024, closeOnBackpressureLimit: true,
  open(ws: ViewerSocket) { ws.data.viewer.open(ws); },
  message(ws: ViewerSocket, message: string | Uint8Array) { ws.data.viewer.receive(message); },
  close(ws: ViewerSocket) { ws.data.viewer.close(); },
};

export class WorkbenchViewer {
  private socket?: ViewerSocket;
  private watch?: {workspace:boolean; authorization?:string};
  private snapshotBusy = false;
  private dirty = false;
  private last = "";
  private projection?: AbortController;
  private generation=0;
  private interactingUntil=0;
  private sentAt=-Infinity;
  private inFlight=0;
  private frameTimer?:ReturnType<typeof setTimeout>;
  private latest?:Uint8Array;
  private pressure?: (slow:boolean)=>void;
  private readonly leases = new Map<string,string>();
  private sequence = Promise.resolve();
  constructor(private chrome: ManagedBrowser, private auth: BrowserAuthorizations, private command: Command, private remove: () => void, private clock: Clock, private showWorkbench: () => boolean) {}
  open(socket: ViewerSocket) { this.socket = socket; }
  private send(data: unknown) { this.socket?.send(JSON.stringify(data)); }
  refresh() {
    if (!this.showWorkbench()) this.resetPreview();
    this.dirty = true;
    if (!this.socket || !this.watch || this.snapshotBusy) return;
    this.snapshotBusy = true;
    void Promise.resolve().then(async () => {
      while (this.dirty && this.socket && this.watch) {
        this.dirty = false;
        const watch = this.watch;
        const status = { ...this.chrome.status(), showWorkbench: this.showWorkbench() };
        const workspace = status.showWorkbench && status.state === "ready" && watch.workspace ? await this.chrome.workspaceTabs() : undefined;
        const location = watch.authorization ? await this.auth.location(watch.authorization) : undefined;
        const snapshot = JSON.stringify({type:"state", status, workspace, location});
        if (this.watch === watch && status.showWorkbench === this.showWorkbench() && snapshot !== this.last) { this.last = snapshot; this.socket?.send(snapshot); }
      }
    }).catch(() => this.socket?.close(1011,"snapshot unavailable")).finally(() => { this.snapshotBusy = false; if (this.dirty) this.refresh(); });
  }
  receive(raw: string | Uint8Array) {
    if (typeof raw !== "string" || !this.socket) return this.close(true);
    let m;
    try { m = JSON.parse(raw); } catch { this.close(true); return; }
    if (!m || typeof m !== "object") return this.close(true);
    if (m.type === "watch" && (!m.authorization || typeof m.authorization === "string" && safeId.test(m.authorization))) {
      this.watch = {workspace:m.workspace === true, authorization:m.authorization}; this.last = ""; this.refresh(); return;
    }
    if (m.type === "hide") { this.resetPreview(); return; }
    if (m.type === "view" && typeof m.account === "string" && safeId.test(m.account) && typeof m.tab === "string" && safeId.test(m.tab)
        && Number.isSafeInteger(m.generation) && Number.isInteger(m.width) && Number.isInteger(m.height)
        && m.width > 0 && m.height > 0 && m.width <= 8192 && m.height <= 8192 && Number.isFinite(m.scale)) {
      if (!this.showWorkbench()) return;
      this.resetPreview();
      const controller = this.projection = new AbortController();
      const scale = Math.min(3, Math.max(1,m.scale), Math.sqrt(16777216 / (m.width*m.height)));
      void this.project(m.account, m.tab, {width:m.width,height:m.height,scale}, m.generation, controller).catch(() => {
        if (!controller.signal.aborted) this.socket?.close(1011,"projection unavailable");
      });
      return;
    }
    if (m.type === "ack") {
      if (m.generation === this.generation && this.inFlight) {
        const elapsed=this.clock.monotonic()-this.inFlight;
        this.pressure?.(elapsed>0.22 || (this.socket?.getBufferedAmount() ?? 0)>512*1024);
        this.inFlight=0; this.flush();
      }
      return;
    }
    if (m.type !== "command" || !Number.isSafeInteger(m.id) || typeof m.path !== "string" || !safeCommand.test(m.path)) return this.close(true);
    this.sequence = this.sequence.then(async () => {
      if (!this.socket) return;
      if (m.path.endsWith("/input")) this.interactingUntil=this.clock.monotonic()+1.5;
      const response = await this.command(m.path,m.body);
      const result = await response.json() as Record<string,unknown>;
      if (m.path.endsWith("/claim") && typeof result.token === "string") {
        const path = m.path.slice(0,-6);
        if (this.socket) this.leases.set(path,result.token);
        else await this.command(path + "/release",{token:result.token});
      }
      if (m.path.endsWith("/release")) this.leases.delete(m.path.slice(0,-8));
      this.send({type:"result",id:m.id,ok:response.ok,result});
    }).catch(() => this.send({type:"result",id:m.id,ok:false,result:{error:"浏览器操作未完成"}}));
  }
  private resetPreview() {
    this.projection?.abort();
    this.projection=undefined;
    clearTimeout(this.frameTimer);
    this.frameTimer=undefined; this.latest=undefined; this.inFlight=0; this.pressure=undefined;
  }
  private flush() {
    const ws=this.socket;
    if (!ws || !this.latest || this.inFlight || this.frameTimer) return;
    const now=this.clock.monotonic();
    const rate=now<this.interactingUntil ? 30 : 15;
    const delay=(this.sentAt + 1/rate - now)*1000;
    if (delay>0.5) {
      this.frameTimer=setTimeout(()=>{this.frameTimer=undefined;this.flush();},Math.ceil(delay));
      return;
    }
    const image=this.latest;
    this.latest=undefined;
    const packet=new Uint8Array(4+image.byteLength);
    new DataView(packet.buffer).setUint32(0,this.generation);
    packet.set(image,4);
    this.sentAt=now;
    this.inFlight=now || Number.EPSILON;
    if (!ws.send(packet,false)) ws.close(1011,"frame delivery failed");
  }
  private async project(account: string, tab: string, viewport: {width:number;height:number;scale:number}, generation: number, controller: AbortController) {
    this.generation=generation;
    await this.chrome.openTab(account,undefined,tab,true);
    controller.signal.throwIfAborted();
    const handle=await this.chrome.subscribeFrames(account,tab,viewport,{
      detail:true,
      frame:image=>{
        if (controller.signal.aborted) return;
        this.latest=image;
        if (this.inFlight && this.clock.monotonic()-this.inFlight>0.3) this.pressure?.(true);
        this.flush();
      },
      ended:()=>{ if (!controller.signal.aborted) this.socket?.close(1011,"projection ended"); }
    },controller.signal);
    if (!controller.signal.aborted) this.pressure=handle.pressure;
  }
  close(notify = false) {
    const ws = this.socket;
    this.socket = undefined;
    this.resetPreview();
    this.remove();
    for (const [path,token] of this.leases) void this.command(path + "/release",{token}).catch(() => undefined);
    this.leases.clear();
    if (notify) ws?.close(1001);
  }
}
