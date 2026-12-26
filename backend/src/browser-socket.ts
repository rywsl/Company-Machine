import { desktopBitmap, type DesktopControl } from "./crossdesk-local";
import { BrowserControl, controlPath } from "./browser-control";
import { randomUuid, type Clock } from "./legacy/foundation";
import type { ManagedBrowser } from "./managed-browser";
import type { BrowserAuthorizations, BrowserAuthorizationStatus } from "./browser-authorization";
import type { WebVerificationProgress } from "./browser-authorization-status";
import type { BrowserTab } from "./managed-browser";

export const workbenchSocketPath = /^\/api\/(?:v1|async)\/browser\/socket$/;
const protocols = new Set(["mao.browser.v1", "mao.browser.v2"]);
export const browserWorkbenchCapabilities = {
  protocol: "mao.browser.v2",
  cdp: true,
  script: true,
  targets: true,
  fileUpload: true,
  fileDownload: true,
  clipboard: true,
  permissions: true,
  input: ["mouse", "touch", "pointer", "pen", "keyboard", "composition", "clipboard"],
} as const;
const safeId = /^[\w.:%-]{1,192}$/;
const controlCommand = /^\/accounts\/([\w.:%-]+)\/tabs(?:\/([\w.:%-]+))?\/(takeover|heartbeat|handback|clear|create|input|navigate|close|dialog|file-upload|file-download|clipboard|permission|target|cdp|script)$/;
const settingsCommand = /^\/(settings|retry|authorizations\/[\w.:%-]+\/code)$/;
type Command = (path: string, data: unknown, current?: () => Promise<boolean>, owner?: string) => Promise<Response>;
type ReadAuthorization = () => Promise<BrowserAuthorizationStatus | undefined>;
type Viewport = {width:number;height:number;scale:number};
export type AuthorizationWorkbench = {
  id: string;
  accountId: string;
  expiresAt: number;
  current(): Promise<boolean>;
  tabs(): Promise<BrowserTab[]>;
  progress?(): Promise<{ verification?: WebVerificationProgress; canOpenVerification?: boolean; canConfirmLogin?: boolean }>;
};
type TicketAccess = { command: Command; scope?: AuthorizationWorkbench } | { readAuthorization: ReadAuthorization };
type BrowserViewer = Pick<WorkbenchViewer, "open" | "receive" | "refresh" | "close"> & { readonly authorizationId?:string; refreshAuthorization?(): void };
export type ViewerSocket = {
  data: {viewer: BrowserViewer; executor?:boolean};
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
  constructor(private chrome: ManagedBrowser, private auth: BrowserAuthorizations, private clock: Clock, private showWorkbench: () => boolean, private publicOrigin?:string, private desktop?: DesktopControl) {
    this.unsubscribe = chrome.subscribe(kind => {
      if (kind === "document") for (const viewer of this.viewers) viewer.refreshAuthorization?.();
      else this.changed();
    });
  }

  ticket(origin: string, command: Command) {
    return this.issue(origin, { command });
  }
  authorizationWorkbenchTicket(origin: string, scope: AuthorizationWorkbench, command: Command) {
    return this.issue(origin, { scope, command });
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
    if (!protocols.has(version) || !ticket || ticket.expires <= this.clock.monotonic() ||
        request.headers.get("origin") !== ticket.origin ||
        (new URL(request.url).origin !== ticket.origin && ticket.origin !== this.publicOrigin)) return new Response(null,{status:403});
    this.tickets.delete(token);
    const remove = () => this.viewers.delete(viewer);
    const viewer: BrowserViewer = "readAuthorization" in ticket.access
      ? new AuthorizationStatusViewer(ticket.access.readAuthorization, remove)
      : new WorkbenchViewer(this.chrome, this.auth, ticket.access.command, remove, this.clock, this.showWorkbench, ticket.access.scope, ticket.access.scope ? undefined : this.desktop);
    if (!server.upgrade(request,{data:{viewer}, headers:{"sec-websocket-protocol":version}})) return new Response(null,{status:400});
    this.viewers.add(viewer);
  }
  changed() { for (const viewer of this.viewers) viewer.refresh(); }
  finishAuthorization(id:string) {
    for (const viewer of this.viewers) if (viewer.authorizationId===id) viewer.close(true);
  }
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
  idleTimeout: 0, sendPings: true, maxPayloadLength: 256 * 1024,
  backpressureLimit: 8 * 1024 * 1024, closeOnBackpressureLimit: true,
  open(ws: ViewerSocket) { ws.data.viewer.open(ws); },
  message(ws: ViewerSocket, message: string | Uint8Array<ArrayBuffer>) {
    if (!ws.data.executor && Buffer.byteLength(message)>128*1024) return ws.close(1009,"control frame limit");
    ws.data.viewer.receive(message);
  },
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
  private readonly control: BrowserControl;
  private commandId = 0;
  private emptyAccount?: string;
  private sequence = Promise.resolve();
  get authorizationId() { return this.scope?.id; }
  private scopeDeadline?: ReturnType<typeof setTimeout>;
  private awaitingScope = false;
  private tabs = new Set<string>();
  private view?: { account: string; tab: string };
  private privateView?: { account:string; tab:string };
  private acknowledged = false;
  private readonly projectionOwner = randomUuid();
  private viewRevision = 0;
  private viewOrigin?: string;
  private viewDialog?: Awaited<ReturnType<ManagedBrowser["currentDialog"]>>;
  private pendingProjection?: {account:string;tab:string;viewport:Viewport;controller:AbortController};
  private startingFrames = false;
  private frameChecking = false;
  constructor(private chrome: ManagedBrowser, private auth: BrowserAuthorizations, private command: Command, private remove: () => void,
    private clock: Clock, private showWorkbench: () => boolean, private scope?: AuthorizationWorkbench, private desktop?: DesktopControl) {
    this.control = new BrowserControl(chrome, clock, value => this.send(value), scope ? this.projectionOwner : undefined,
      scope ? () => { this.auth.returnNative(scope.id); } : undefined, desktop);
  }
  open(socket: ViewerSocket) {
    this.socket = socket;
    if (this.scope) {
      this.watch = { workspace: true };
      this.scheduleScopeDeadline();
      this.refresh();
    }
  }
  private scheduleScopeDeadline() {
    if (!this.scope || !this.socket || !Number.isFinite(this.scope.expiresAt)) return;
    const remaining = this.scope.expiresAt - this.clock.now().getTime();
    if (remaining <= 0) return this.close(true);
    this.scopeDeadline = setTimeout(() => this.scheduleScopeDeadline(),Math.min(remaining,2147483647));
  }
  refreshAuthorization() { if (this.scope) this.refresh(); }
  private send(data: unknown) { this.socket?.send(JSON.stringify(data)); }
  private visible() { return this.scope ? this.scope.expiresAt > this.clock.now().getTime() : this.showWorkbench() || !!this.desktop?.tab(); }
  refresh() {
    if (!this.visible()) {
      if (this.scope) return this.close(true);
      this.resetPreview();
    }
    if (this.scope) this.awaitingScope = true;
    this.dirty = true;
    if (!this.socket || !this.watch || this.snapshotBusy) return;
    this.snapshotBusy = true;
    void Promise.resolve().then(async () => {
      while (this.dirty && this.socket && this.watch) {
        this.dirty = false;
        const watch = this.watch;
        const status = { ...this.chrome.status(), showWorkbench: this.scope ? this.visible() : this.showWorkbench(),
          ...(!this.scope && this.desktop && { desktop:this.desktop.status() }) };
        let workspace;
        let location;
        let dialog;
        const scope = this.scope;
        if (scope) {
          if (!await scope.current() || status.state !== "ready") return this.close(true);
          const tabs = (await scope.tabs()).map(tab => ({
            ...tab, title: tab.openerId ? "授权弹窗" : "授权页面",
            url: tab.url === "about:blank" ? tab.url : new URL(tab.url).origin, accountId: scope.accountId,
          }));
          if (!this.socket || !this.visible()) return this.close(true);
          this.tabs = new Set(tabs.map(tab => tab.id));
          if (this.view && !this.tabs.has(this.view.tab)) this.resetPreview();
          this.awaitingScope = this.dirty;
          workspace = {tabs, defaultAccountId: scope.accountId};
          const progress = await scope.progress?.();
          location = {id:scope.id, accountId:scope.accountId, tabId:tabs.at(-1)?.id ?? "", status:"pending",
            detail:progress?.verification?.code ?? "", canEnterCode:false, ...progress};
          const active = tabs.find(tab => tab.id === this.view?.tab);
          if (active && this.viewOrigin !== undefined && this.viewOrigin !== active.url) {
            this.viewRevision++;
            this.resetPreview(true);
          }
          if (active && this.view) this.viewOrigin = active.url;
          const dialogTab = this.view?.tab ?? location.tabId;
          if (dialogTab) dialog = await this.chrome.currentDialog(scope.accountId,dialogTab);
          if (!this.socket || !this.visible() || this.dirty) continue;
          if (dialog && dialog.id !== this.viewDialog?.id) {
            this.acknowledged = false;
            this.inFlight = 0;
            this.latest = undefined;
          }
          this.viewDialog = dialog;
        } else {
          workspace = status.showWorkbench && status.state === "ready" && watch.workspace ? await this.chrome.workspaceTabs() : undefined;
          const desktops = this.desktop?.tabs?.() ?? (this.desktop?.tab() ? [this.desktop.tab()!] : []);
          if (desktops.length && watch.workspace) {
            workspace = {tabs:[...(workspace?.tabs ?? []),...desktops],defaultAccountId:workspace?.defaultAccountId ?? ""};
          }
          this.emptyAccount = workspace && !workspace.tabs.length ? workspace.defaultAccountId : undefined;
          const view = this.view;
          if (view && !workspace?.tabs.some(tab => tab.accountId === view.account && tab.id === view.tab)) this.resetPreview();
          if (view && view === this.view && !this.desktop?.matches(view.account,view.tab)) dialog = await this.chrome.currentDialog?.(view.account, view.tab);
          if (!this.socket || view !== this.view || this.dirty) { this.dirty = true; continue; }
          if (dialog && this.viewDialog?.id !== dialog.id) {
            this.acknowledged = false;
            this.inFlight = 0;
            this.latest = undefined;
          }
          this.viewDialog = dialog;
          location = watch.authorization ? await this.auth.location(watch.authorization) : undefined;
        }
        const snapshot = JSON.stringify({type:"state", status, workspace, location, dialog,
          capabilities: browserWorkbenchCapabilities, ...(scope && {viewRevision:this.viewRevision})});
        if (this.watch === watch && (status.showWorkbench || !!this.desktop?.tab()) === this.visible() && snapshot !== this.last) { this.last = snapshot; this.socket?.send(snapshot); }
        if (this.view && (this.acknowledged || dialog)) this.control.offer(this.view, this.generation, dialog?.id);
        else if (!scope && this.emptyAccount && this.visible()) this.control.offer({ account: this.emptyAccount }, this.generation);
        if (!this.viewDialog) this.resumeFrames();
        this.flush();
      }
    }).catch(() => {
      if (this.scope) this.close(true);
      else this.socket?.close(1011,"snapshot unavailable");
    }).finally(() => { this.snapshotBusy = false; if (this.dirty && this.socket) this.refresh(); });
  }
  receive(raw: string | Uint8Array<ArrayBuffer>) {
    if (typeof raw !== "string" || !this.socket) return this.close(true);
    let m;
    try { m = JSON.parse(raw); } catch { this.close(true); return; }
    if (!m || typeof m !== "object") return this.close(true);
    if (m.type === "watch" && (!m.authorization || typeof m.authorization === "string" && safeId.test(m.authorization))) {
      if (this.scope && m.authorization && m.authorization !== this.scope.id) return this.close(true);
      this.watch = {workspace:m.workspace === true, authorization:m.authorization}; this.last = ""; this.refresh(); return;
    }
    if (m.type === "hide") { this.resetPreview(); this.refresh(); return; }
    if (m.type === "view" && typeof m.account === "string" && safeId.test(m.account) && typeof m.tab === "string" && safeId.test(m.tab)
        && Number.isSafeInteger(m.generation) && Number.isInteger(m.width) && Number.isInteger(m.height)
        && m.width > 0 && m.height > 0 && m.width <= 8192 && m.height <= 8192 && Number.isFinite(m.scale)) {
      if (!this.visible() || !this.watch?.workspace || !this.scope && !this.showWorkbench() && !this.desktop?.matches(m.account,m.tab)) return;
      if ((this.scope && m.account !== this.scope.accountId) || m.generation <= this.generation || m.generation > 0xffffffff) {
        return this.close(true);
      }
      this.resetPreview(this.privateView?.account === m.account && this.privateView?.tab === m.tab);
      const controller = this.projection = new AbortController();
      this.view = {account:m.account, tab:m.tab};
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
        this.acknowledged = true;
        if (this.view) this.control.offer(this.view, this.generation, this.viewDialog?.id);
        this.inFlight=0; this.flush();
      }
      return;
    }
    if (m.type !== "command" || !Number.isSafeInteger(m.id) || m.id <= this.commandId || typeof m.path !== "string") {
      return this.rejectCommand(m?.id);
    }
    this.commandId = m.id;
    const projection = this.projection;
    const generation = this.generation;
    const scope = this.scope;
    this.sequence = this.sequence.then(async () => {
      if (!this.socket) return;
      if (!scope && settingsCommand.test(m.path)) {
        const response = await this.command(m.path, m.body);
        return this.send({type:"result", id:m.id, ok:response.ok, result:await response.json()});
      }
      const match = controlCommand.exec(m.path);
      if (!match || !this.watch?.workspace || !this.visible()) return this.rejectCommand(m.id);
      const [, rawAccount, rawTab, operation] = match;
      const account = decodeURIComponent(rawAccount);
      const tab = rawTab ? decodeURIComponent(rawTab) : undefined;
      const path = controlPath({account, tab});
      if (m.path !== path + "/" + operation || (scope && (account !== scope.accountId || !tab ||
          ["navigate","close","create","target","file-download"].includes(operation)))) return this.rejectCommand(m.id);
      const current = async () => {
        if (!this.socket || !this.visible() || !this.watch?.workspace || m.generation !== generation || this.generation !== generation) return false;
        if (!tab) return !scope && !this.view && this.emptyAccount === account;
        if (!projection || projection.signal.aborted || this.view?.account !== account || this.view.tab !== tab) return false;
        if (!["clear","heartbeat","handback"].includes(operation)) {
          if (this.viewDialog ? !["takeover","dialog"].includes(operation) || this.viewDialog.id !== m.body?.dialogId
            : !this.acknowledged || operation === "dialog") return false;
        }
        return (!scope || (this.tabs.has(tab) && await scope.current())) && !projection.signal.aborted && this.visible();
      };
      if (!await current()) return this.rejectCommand(m.id);
      const done = (result: unknown) => this.send({type:"result", id:m.id, ok:true, result});
      if (operation === "takeover") {
        const lease = await this.control.take(path, generation, m.body?.challenge, current);
        return lease ? done(lease) : this.rejectCommand(m.id);
      }
      if (!this.control.owns(path, generation, m.body?.token)) return this.rejectCommand(m.id);
      if (operation === "heartbeat" || operation === "clear" || operation === "handback") {
        return await this.control.change(operation, current) ? done({ok:true}) : this.rejectCommand(m.id);
      }
      const guarded = async () => await current() && this.control.owns(path, generation, m.body?.token);
      if (tab && this.desktop?.matches(account,tab)) {
        if (operation !== "input") return this.rejectCommand(m.id);
        await this.desktop.input(account,tab,m.body.token,m.body.input,guarded);
        return done({ok:true});
      }
      if (operation === "create") {
        if (scope) return this.rejectCommand(m.id);
        const response = await this.command(controlPath({account}), m.body, guarded);
        if (response.ok) this.control.reset();
        return this.send({type:"result", id:m.id, ok:response.ok, result:await response.json()});
      }
      if (!tab) return this.rejectCommand(m.id);
      if (operation === "input") this.interactingUntil = this.clock.monotonic() + 1.5;
      if (operation === "dialog") {
        const { dialogId, accept, promptText } = m.body;
        if (typeof accept !== "boolean" || (promptText !== undefined && typeof promptText !== "string")) return this.rejectCommand(m.id);
        await this.chrome.respondToDialog(account, tab, dialogId, accept, promptText, guarded);
        return done({ok:true});
      }
      const response = await this.command(m.path, m.body, guarded, scope ? this.projectionOwner : undefined);
      if (operation === "close" && response.ok) this.control.reset();
      this.send({type:"result",id:m.id,ok:response.ok,result:await response.json()});
    }).catch(() => this.send({type:"result",id:m.id,ok:false,result:{error:"浏览器操作未完成"}}));
  }
  private rejectCommand(id: number) {
    this.send({type:"result",id,ok:false,result:{error:"请等待当前授权页面显示后再操作"}});
  }
  private resetPreview(keepPrivateView = false) {
    this.projection?.abort();
    if (!keepPrivateView && this.privateView) {
      this.chrome.endAuthorizationProjection(this.privateView.account,this.privateView.tab,this.projectionOwner);
      this.privateView=undefined;
    }
    this.projection=undefined;
    this.view=undefined;
    this.viewOrigin=undefined;
    this.viewDialog=undefined;
    this.pendingProjection=undefined;
    this.acknowledged=false;
    clearTimeout(this.frameTimer);
    this.frameTimer=undefined; this.latest=undefined; this.inFlight=0; this.pressure=undefined;
    this.control.reset();
  }
  private flush() {
    const ws=this.socket;
    if (!ws || !this.latest || this.inFlight || this.frameTimer || this.frameChecking || this.awaitingScope || this.viewDialog || !this.visible()) return;
    const now=this.clock.monotonic();
    const rate=now<this.interactingUntil ? 30 : 15;
    const delay=(this.sentAt + 1/rate - now)*1000;
    if (delay>0.5) {
      this.frameTimer=setTimeout(()=>{this.frameTimer=undefined;this.flush();},Math.ceil(delay));
      return;
    }
    if (this.scope) {
      const controller = this.projection;
      this.frameChecking=true;
      void this.scope.current().then(current => {
        if (!current) return this.close(true);
        if (controller && !controller.signal.aborted && !this.awaitingScope && !this.viewDialog && this.visible()) this.sendFrame(ws);
      }).catch(() => this.close(true)).finally(() => {this.frameChecking=false;this.flush();});
      return;
    }
    this.sendFrame(ws);
  }
  private sendFrame(ws: ViewerSocket) {
    const image=this.latest;
    if (!image || ws !== this.socket || this.inFlight) return;
    this.latest=undefined;
    const packet=new Uint8Array(4+image.byteLength);
    new DataView(packet.buffer).setUint32(0,this.generation);
    packet.set(image,4);
    this.sentAt=this.clock.monotonic();
    this.inFlight=this.sentAt || Number.EPSILON;
    if (!ws.send(packet,false)) ws.close(1011,"frame delivery failed");
  }
  private async project(account: string, tab: string, viewport: Viewport, generation: number, controller: AbortController) {
    this.generation=generation;
    if (!this.scope && this.desktop?.matches(account,tab)) {
      this.desktop.select?.(account,tab);
      while (!controller.signal.aborted && this.desktop.matches(account,tab)) {
        if (!this.inFlight && !this.latest && (this.socket?.getBufferedAmount() ?? Infinity) < 512*1024) {
          const image = await this.desktop.frame();
          if (controller.signal.aborted || image.generation !== tab) return;
          this.latest = desktopBitmap(image);
          this.flush();
        }
        await new Promise(resolve=>setTimeout(resolve,150));
      }
      return;
    }
    if (this.scope) {
      if (!await this.scope.current()) return this.close(true);
      const permitted = (await this.scope.tabs()).find(candidate => candidate.id === tab);
      if (!permitted) return this.close(true);
      controller.signal.throwIfAborted();
      this.viewOrigin = permitted.url === "about:blank" ? permitted.url : new URL(permitted.url).origin;
      if (!this.privateView) {
        await this.chrome.beginAuthorizationProjection(account,tab,this.projectionOwner,controller.signal,this.scope.id);
        if (controller.signal.aborted) {
          this.chrome.endAuthorizationProjection(account,tab,this.projectionOwner);
          return;
        }
        this.privateView={account,tab};
      }
      this.pendingProjection = {account,tab,viewport,controller};
      this.refresh();
      return;
    }
    await this.chrome.openTab(account,undefined,tab,true);
    controller.signal.throwIfAborted();
    this.pendingProjection = {account,tab,viewport,controller};
    this.refresh();
  }
  private resumeFrames() {
    const pending = this.pendingProjection;
    if (!pending || this.startingFrames || pending.controller.signal.aborted) return;
    this.startingFrames = true;
    const {account,tab,viewport,controller} = pending;
    void this.attachFrames(account,tab,viewport,controller).then(() => {
      if (this.pendingProjection === pending) this.pendingProjection=undefined;
    }).catch(async error => {
      if (controller.signal.aborted) return;
      if ((error as {code?:string}).code === "BROWSER_NATIVE_DIALOG_PENDING" || await this.chrome.currentDialog(account,tab)) this.refresh();
      else this.socket?.close(1011,"projection unavailable");
    }).finally(() => { this.startingFrames=false; if (this.pendingProjection !== pending) this.resumeFrames(); });
  }
  private async attachFrames(account: string, tab: string, viewport: Viewport, controller: AbortController) {
    controller.signal.throwIfAborted();
    const handle=await this.chrome.subscribeFrames(account,tab,undefined,{
      detail:true,
      frame:image=>{
        if (controller.signal.aborted) return;
        this.latest=image;
        if (this.inFlight && this.clock.monotonic()-this.inFlight>0.3) this.pressure?.(true);
        this.flush();
      },
      ended:()=>{
        if (controller.signal.aborted) return;
        if (!this.scope && !this.viewDialog) { this.socket?.close(1011,"projection ended"); return; }
        this.latest = undefined;
        this.pendingProjection = {account,tab,viewport,controller};
        this.refresh();
      }
    },controller.signal,this.scope ? this.projectionOwner : undefined);
    if (!controller.signal.aborted) this.pressure=handle.pressure;
  }
  close(notify = false) {
    const ws = this.socket;
    this.socket = undefined;
    this.resetPreview();
    clearTimeout(this.scopeDeadline);
    this.remove();
    if (notify) ws?.close(this.scope ? 1008 : 1001,this.scope ? "authorization ended" : undefined);
  }
}
