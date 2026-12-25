import { createHash } from "node:crypto";
import { SharedProjection, type FrameConsumer, type Viewport } from "./browser-projection";
import type { VisualSource } from "./browser-vision";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromeFullVersion, pinnedChromeMajor } from "./chrome-locate";
import { resolveChrome } from "./chrome-install";
import { ChromeSession, type ChromeDialogType, type ChromeTarget } from "./chrome-session";
import { browserInput, browserPageAction, browserCdpMethodScope, checkOrigin, browserAddress, type BrowserAction, type BrowserActionResult, type BrowserCondition, type BrowserDocumentCheck, type BrowserInput } from "./managed-browser-page";
import { type CaptchaScan } from "./browser-captcha";
import { FactoryError } from "./legacy/errors";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { redactHumanActionText } from "./human-action-cards";
import { performBrowserCapability } from "./browser-capabilities";
import { browserRuntimeEnvironment, browserRuntimeSettings, type BrowserDriver } from "./browser-runtime";
import { BrowserLoginObserver } from "./browser-login-observer";

export type { BrowserAction, BrowserActionResult, BrowserCondition, BrowserInput } from "./managed-browser-page";
export type BrowserStatus = {
  enabled: boolean;
  state: "disabled" | "starting" | "installing" | "ready" | "failed";
  driver?: BrowserDriver;
  connectedToLocalChrome?: boolean;
  progress?: number;
  version?: string;
  error?: string;
};
export type BrowserAccount = { id: string; name: string };
export type BrowserTab = { id: string; url: string; title: string; openerId?: string };
export type BrowserSessionHealth = {
  state: "missing" | "dormant" | "off_origin" | "reachable" | "verified" | "unknown";
  checkedAt: string;
};
export type BrowserOwner = { kind: "human" | "agent" | "script" | "captcha"; id: string; origins?: string[] };
export type BrowserLease = { token: string; owner: BrowserOwner; expiresAt: number };
type Scope = { origins: readonly string[] };
type TabSlot = Omit<BrowserTab, "title"> & { humanHold?: boolean };
type Account = BrowserAccount & { tabs: TabSlot[] };
type LiveTab = { targetId: string; sessionId?: string; viewport?: Viewport; inputScale?: number; loginWatch?: BrowserLoginObserver; dialogWatch?: boolean; unopenedAuthorization?: string };
type RunningAccount = { chrome: ChromeSession; tabs: Map<string, LiveTab>; sync?: Promise<BrowserTab[]> };
type BrowserTransfer = { id: string; path: string; name: string; mimeType: string; size: number; received: number; complete: boolean };
type BrowserOptions = {
  root: string;
  executable?: string;
  driver?: BrowserDriver;
  cloakRoot?: string;
  connectUrl?: string;
  onChanged?: (status: BrowserStatus) => void;
  allowLoopback?: boolean;
  clock?: Clock;
};

const objectId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const leaseDuration = 2 * 60_000;
const featureDisabled = () => new FactoryError("BROWSER_DISABLED", "请先在用户设置启用内置浏览器");
const tabMissing = () => new FactoryError("BROWSER_TAB_MISSING", "找不到此浏览器标签页");
const tabBusy = () => new FactoryError("BROWSER_TAB_BUSY", "此标签页正在由另一个操作方控制");
const pageTitle = (title: string) => redactHumanActionText(title.slice(0, 250)) ?? "";

function publicAddress(raw: string): string {
  if (raw === "about:blank") return raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "about:blank";
    return url.origin + url.pathname;
  } catch {
    return "about:blank";
  }
}

function readAccounts(path: string): Account[] {
  try {
    const records = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(records)) throw new Error("invalid browser registry");
    return records.map(record => {
      if (typeof record.id !== "string" || !objectId.test(record.id) || typeof record.name !== "string" || !Array.isArray(record.tabs)) {
        throw new Error("invalid browser account");
      }
      const tabs = record.tabs.map((tab: TabSlot) => {
        if (typeof tab.id !== "string" || !objectId.test(tab.id) || typeof tab.url !== "string"
          || (tab.openerId !== undefined && !objectId.test(tab.openerId))) throw new Error("invalid browser tab");
        return { id: tab.id, url: publicAddress(tab.url), openerId: tab.openerId, ...(tab.humanHold === true && { humanHold: true }) };
      });
      return { id: record.id, name: record.name, tabs };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw new FactoryError("BROWSER_STATE_INVALID", "浏览器账号记录无法读取");
  }
}

export class ManagedBrowser {
  private state: BrowserStatus = { enabled: false, state: "disabled" };
  private executable?: string;
  private installation?: AbortController;
  private installing?: Promise<void>;
  private readonly profiles = new Map<string, Promise<RunningAccount>>();
  private readonly leases = new Map<string, BrowserLease & { projectionOwner?: string }>();
  private readonly heldInputs = new Map<string, Map<string, BrowserInput>>();
  private readonly privateProjections = new Map<string, { authorizationId: string; owners: Set<string>; viewport?: Viewport }>();
  private readonly nativeHandoffs = new Map<string, string>();
  private readonly lastProbes = new Map<string, { revision:string | null; health:BrowserSessionHealth }>();
  private readonly projections = new Map<string, SharedProjection>();
  private readonly actions = new Map<string, Promise<unknown>>();
  private readonly transfers = new Map<string, BrowserTransfer>();
  private stopping?: Promise<void>;
  private chromeMajor?: number;
  private driver: BrowserDriver = "rebrowser";
  private cloakRoot?: string;
  private connectUrl?: string;
  private readonly registry: string;
  private readonly records: Account[];
  private readonly clock: Clock;

  constructor(private readonly options: BrowserOptions) {
    this.clock = options.clock ?? new SystemClock();
    this.registry = join(options.root, "accounts.json");
    this.records = readAccounts(this.registry);
  }

  private readonly listeners = new Set<(kind: "status" | "tabs" | "document" | "access") => void>();
  subscribe(listener: (kind: "status" | "tabs" | "document" | "access") => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private changed(kind: "status" | "tabs" | "document" | "access") {
    for (const listener of this.listeners) listener(kind);
  }

  status(): BrowserStatus {
    return { ...this.state };
  }

  setEnabled(enabled: boolean): BrowserStatus {
    if (!enabled) {
      this.update({ enabled, state: "disabled" });
      this.installation?.abort();
      this.shutdown();
    } else if (this.state.state === "disabled") {
      this.start();
    }
    return this.status();
  }

  retry(): BrowserStatus {
    if (this.state.enabled && this.state.state === "failed") this.start();
    return this.status();
  }

  close(): Promise<void> {
    this.installation?.abort();
    return this.shutdown();
  }

  private update(status: BrowserStatus) {
    this.state = status;
    this.changed("status");
    this.options.onChanged?.(this.status());
  }

  private start() {
    const previous = this.installing;
    const stopped = this.stopping;
    const controller = new AbortController();
    this.installation = controller;
    this.update({ enabled: true, state: "starting" });
    this.installing = (async () => {
      try {
        await previous;
        await stopped;
        controller.signal.throwIfAborted();
        const runtime = browserRuntimeSettings(browserRuntimeEnvironment(process.env, {
          driver: this.options.driver, cloakRoot: this.options.cloakRoot, connectUrl: this.options.connectUrl,
        }));
        if (runtime.connectUrl && this.records.length > 1) {
          throw new FactoryError("BROWSER_CDP_SINGLE_ACCOUNT", "连接本机 Chrome 时只能保留一个内置浏览器账号，以免多个账号共用同一档案");
        }
        this.driver = runtime.driver;
        this.cloakRoot = runtime.cloakRoot;
        this.connectUrl = runtime.connectUrl;
        const { executable, major: pinnedMajor } = runtime.connectUrl
          ? { executable: undefined, major: pinnedChromeMajor() }
          : await resolveChrome({
            chromeExecutable: this.options.executable, chromeRoot: join(this.options.root, "runtime"),
            driver: runtime.driver, cloakRoot: runtime.cloakRoot,
          }, {
            signal: controller.signal,
            progress: progress => {
              if (!controller.signal.aborted) this.update({ enabled: true, state: "installing", progress,
                driver: runtime.driver, connectedToLocalChrome: Boolean(runtime.connectUrl) });
            },
          });
        controller.signal.throwIfAborted();
        if (this.state.state === "installing") this.update({ enabled: true, state: "starting",
          driver: runtime.driver, connectedToLocalChrome: Boolean(runtime.connectUrl) });
        // The version probe must never flash a desktop window. Ordinary browsing is
        // headless; only an explicit authorization handoff gets a headed profile.
        const probe = await ChromeSession.start(executable, join(this.options.root, "probe"), this.clock, {
          native: false, pinnedMajor, signal: controller.signal, driver: runtime.driver, cloakRoot: runtime.cloakRoot,
          connectUrl: runtime.connectUrl,
        });
        try {
          const version = chromeFullVersion(probe.version, pinnedMajor);
          controller.signal.throwIfAborted();
          this.executable = executable;
          this.chromeMajor = Number.parseInt(version, 10);
          this.update({ enabled: true, state: "ready", version, driver: runtime.driver,
            connectedToLocalChrome: Boolean(runtime.connectUrl) });
        } finally {
          await probe.close();
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        this.update({ enabled: true, state: "failed", error: error instanceof FactoryError ? error.message : "Chrome 安装或启动失败" });
      }
    })();
  }

  private shutdown(): Promise<void> {
    const previous = this.stopping;
    const profiles = Array.from(this.profiles.values());
    this.profiles.clear();
    for (const projection of this.projections.values()) projection.close();
    this.leases.clear();
    this.heldInputs.clear();
    this.privateProjections.clear();
    this.nativeHandoffs.clear();
    this.lastProbes.clear();
    for (const transfer of this.transfers.values()) rmSync(transfer.path, { force: true });
    this.transfers.clear();
    rmSync(join(this.options.root, "transfers"), { recursive: true, force: true, maxRetries: 3 });
    this.stopping = Promise.allSettled([previous, this.installing, ...profiles.map(async profile => {
      const running = await profile;
      await Promise.all([...running.tabs.values()].map(tab => tab.loginWatch?.close()));
      await running.chrome.close();
    })]).then(() => undefined);
    return this.stopping;
  }

  accounts(): BrowserAccount[] {
    return this.records.map(({ id, name }) => ({ id, name }));
  }

  hasAccount(id: string): boolean {
    return this.records.some(account => account.id === id);
  }

  lastSessionCheck(accountId: string, tabId: string, revision: string | null = null) {
    const sample = this.lastProbes.get(this.key(accountId, tabId));
    return sample?.revision === revision ? sample.health : undefined;
  }

  // A passive probe must never launch a profile, create a target, focus a page or renew a lease.
  async sessionHealth(accountId: string, tabId: string, origin: string, marker?: BrowserCondition, background = false,
    revision: string | null = null): Promise<BrowserSessionHealth> {
    const key = this.key(accountId, tabId);
    const result = (state: BrowserSessionHealth["state"]) => {
      const health = { state, checkedAt: this.clock.now().toISOString() };
      if (background && this.state.state === "ready") {
        this.lastProbes.delete(key);
        if (this.lastProbes.size >= 128) this.lastProbes.delete(this.lastProbes.keys().next().value!);
        this.lastProbes.set(key, {revision,health});
      }
      return health;
    };
    try {
      return await this.serial(accountId, tabId, async () => {
        if (this.state.state !== "ready") return result("unknown");
        const slot = this.account(accountId).tabs.find(tab => tab.id === tabId);
        if (!slot) return result("missing");
        const running = await this.profiles.get(accountId);
        const live = running?.tabs.get(tabId);
        if (!running?.chrome.alive || !live) return result("dormant");
        if (this.nativeHandoffs.has(key) || this.privateProjections.has(key) ||
          (this.leases.get(key)?.expiresAt ?? 0) > this.clock.now().getTime()) return result("unknown");
        const info = (await running.chrome.targets(tabId)).find(target => target.targetId === live.targetId);
        if (!info || !info.url || info.url === "about:blank") return result("unknown");
        if (new URL(info.url).origin !== origin) return result("off_origin");
        if (marker?.origin === origin && live.sessionId && !running.chrome.dialogInfo(tabId)) {
          const page = await browserPageAction(running.chrome, live.sessionId, {type:"probe",condition:marker}, [origin]);
          if (page.matches && !page.captcha?.found) return result("verified");
        }
        return result("reachable");
      });
    } catch {
      return result("unknown");
    }
  }

  createAccount(input: { name: string; id?: string }): BrowserAccount {
    const runtime = browserRuntimeSettings(browserRuntimeEnvironment(process.env, {
      driver: this.options.driver, cloakRoot: this.options.cloakRoot, connectUrl: this.options.connectUrl,
    }));
    if (runtime.connectUrl && this.records.length > 0) {
      throw new FactoryError("BROWSER_CDP_SINGLE_ACCOUNT", "连接本机 Chrome 时只能配置一个内置浏览器账号");
    }
    const id = input.id ?? randomUuid();
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!objectId.test(id) || !name || name.length > 120 || /[\u0000-\u001f]/.test(name)) {
      throw new FactoryError("BROWSER_ACCOUNT_INVALID", "浏览器账号名称或标识无效");
    }
    const existing = this.records.find(account => account.id === id);
    if (existing) {
      if (existing.name !== name) throw new FactoryError("BROWSER_ACCOUNT_EXISTS", "此浏览器账号标识已存在");
      return { id, name };
    }
    this.records.push({ id, name, tabs: [] });
    try {
      this.save();
    } catch (error) {
      this.records.pop();
      throw error;
    }
    return { id, name };
  }

  private save() {
    mkdirSync(this.options.root, { recursive: true, mode: 0o700 });
    const next = join(this.options.root, "accounts-" + randomUuid() + ".json");
    writeFileSync(next, JSON.stringify(this.records), { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(next, this.registry);
    this.changed("tabs");
  }

  private account(id: string): Account {
    const account = this.records.find(item => item.id === id);
    if (!account) throw new FactoryError("BROWSER_ACCOUNT_MISSING", "找不到此浏览器账号");
    return account;
  }

  hasNativeDesktop(): boolean {
    return this.state.state === "ready" && ChromeSession.desktopAvailable();
  }

  private async profile(account: Account): Promise<RunningAccount> {
    if (!this.state.enabled) throw featureDisabled();
    const executable = this.executable;
    if (this.state.state !== "ready" || (!executable && !this.connectUrl)) throw new FactoryError("BROWSER_NOT_READY", "Chrome 尚未就绪");
    const pending = this.profiles.get(account.id);
    if (pending) {
      const live = await pending;
      if (live.chrome.alive) return live;
      if (this.profiles.get(account.id) === pending) this.profiles.delete(account.id);
      return this.profile(account);
    }
    return this.startProfile(account, false);
  }

  private async startProfile(account: Account, native: boolean, previous?: RunningAccount): Promise<RunningAccount> {
    const executable = this.executable;
    if (this.state.state !== "ready" || (!executable && !this.connectUrl)) throw new FactoryError("BROWSER_NOT_READY", "Chrome 尚未就绪");
    const directory = createHash("sha256").update(account.id).digest("hex");
    const directoryPath = join(this.options.root, "profiles", directory);
    const starting = Promise.resolve().then(async () => {
      if (previous) {
        await Promise.all([...previous.tabs.values()].map(tab => tab.loginWatch?.close()));
        await previous.chrome.close();
      }
      if (!this.state.enabled) throw featureDisabled();
      return ChromeSession.start(executable, directoryPath, this.clock, { native, pinnedMajor: this.chromeMajor,
        driver: this.driver, cloakRoot: this.cloakRoot, connectUrl: this.connectUrl });
    });
    const pending = starting.then(async chrome => {
      const tabs = new Map<string, LiveTab>();
      chrome.onEvent((method, params) => {
        if (method === "Page.frameNavigated" || method === "Page.navigatedWithinDocument") this.changed("document");
        if (method === "Target.detachedFromTarget") {
          for (const live of tabs.values()) if (live.sessionId === params.sessionId) {
            void live.loginWatch?.close();
            live.sessionId = undefined;
            live.dialogWatch = undefined;
          }
        }
        if (["Page.javascriptDialogOpening","Page.javascriptDialogClosed","Target.targetCreated","Target.targetInfoChanged","Target.targetDestroyed","disconnected"].includes(method)) {
          if (method === "Target.targetCreated" && this.profiles.get(account.id) === pending
            && this.trackPopup(account, tabs, params.targetInfo as ChromeTarget)) this.save();
          if (method === "Target.targetDestroyed" && this.profiles.get(account.id) === pending) {
            for (const [id, live] of tabs) if (live.targetId === params.targetId) {
              void live.loginWatch?.close();
              tabs.delete(id);
              chrome.clearDialog(id);
              this.leases.delete(this.key(account.id, id));
              this.privateProjections.delete(this.key(account.id, id));
              this.nativeHandoffs.delete(this.key(account.id, id));
              if (this.removeTab(account, id)) this.save();
            }
          }
          this.changed("tabs");
        }
      });
      try {
        await chrome.send("Target.setDiscoverTargets", {discover:true});
        return {chrome, tabs};
      } catch (error) { await chrome.close(); throw error; }
    });
    this.profiles.set(account.id, pending);
    try {
      return await pending;
    } catch (error) {
      if (this.profiles.get(account.id) === pending) this.profiles.delete(account.id);
      throw error;
    }
  }

  async workspaceTabs() {
    const groups = await Promise.all(this.records.map(async account => {
      const tabs = this.profiles.has(account.id) ? await this.tabs(account.id) : account.tabs.map(tab => ({ ...tab, title: "" }));
      return tabs.map(tab => ({ ...tab, accountId: account.id }));
    }));
    return { tabs: groups.flat(), defaultAccountId: this.records[0]?.id ?? "workspace-default" };
  }

  async tabs(accountId: string): Promise<BrowserTab[]> {
    const account = this.account(accountId);
    const running = await this.profile(account);
    running.sync ??= this.listTabs(account, running).finally(() => { running.sync = undefined; });
    return running.sync;
  }

  private trackPopup(account: Account, tabs: Map<string, LiveTab>, target: ChromeTarget): boolean {
    if (target.type !== "page" || !target.openerId) return false;
    const entries = Array.from(tabs);
    if (entries.some(([, tab]) => tab.targetId === target.targetId)) return false;
    const opener = entries.find(([, tab]) => tab.targetId === target.openerId);
    if (!opener) return false;
    const id = randomUuid();
    tabs.set(id, { targetId: target.targetId });
    account.tabs.push({ id, url: publicAddress(target.url), openerId: opener[0] });
    return true;
  }

  private removeTab(account: Account, tabId: string): boolean {
    const index = account.tabs.findIndex(slot => slot.id === tabId);
    if (index < 0) return false;
    const openerId = account.tabs[index].openerId;
    account.tabs.splice(index, 1);
    if (openerId) {
      for (const child of account.tabs) {
        if (child.openerId === tabId) child.openerId = openerId;
      }
    }
    return true;
  }

  private async listTabs(account: Account, running: RunningAccount): Promise<BrowserTab[]> {
    const targets = await running.chrome.targets();
    let changed = false;
    for (const target of targets) if (this.trackPopup(account, running.tabs, target)) changed = true;
    const byId = new Map(targets.map(target => [target.targetId, target]));
    const result = account.tabs.map(slot => {
      const live = running.tabs.get(slot.id);
      const target = live && byId.get(live.targetId);
      if (!target) return { ...slot, title: "" };
      const current = publicAddress(target.url);
      if (slot.url !== current) {
        slot.url = current;
        changed = true;
      }
      return { ...slot, title: pageTitle(target.title) };
    });
    if (changed) this.save();
    return result;
  }

  async openAuthorizationVerification(accountId: string, url: string, tabId: string, openerId: string,
    current: () => Promise<boolean>): Promise<BrowserTab> {
    return this.openTab(accountId,url,tabId,false,{ openerId,current });
  }

  async openAuthorizationEntry(accountId: string, url: string, tabId: string): Promise<BrowserTab> {
    return this.openTab(accountId, url, tabId, false, undefined, true);
  }

  async openTab(accountId: string, url?: string, tabId?: string, existingOnly = false,
    authorization?: { openerId: string; current: () => Promise<boolean> }, authorizationEntry = false): Promise<BrowserTab> {
    const account = this.account(accountId);
    const id = tabId ?? randomUuid();
    if (!objectId.test(id)) throw new FactoryError("BROWSER_TAB_INVALID", "浏览器标签页标识无效");
    const address = url === undefined ? undefined : browserAddress(url, this.options.allowLoopback);
    return this.serial(accountId, "", () => this.serial(accountId, id, async () => {
      let running = await this.profile(account);
      let slot = account.tabs.find(item => item.id === id);
      if (!slot && existingOnly) throw tabMissing();
      if (authorization && (id === authorization.openerId || !objectId.test(authorization.openerId)
        || (slot && slot.openerId !== authorization.openerId) || !await authorization.current())) throw tabMissing();
      const existing = running.tabs.get(id);
      const target = existing && (await running.chrome.targets(id)).find(item => item.targetId === existing.targetId);
      if (slot && target) return this.publicTab(slot, target);
      const start = address ?? slot?.url ?? "about:blank";
      if (running.chrome.native && !running.tabs.size) running = await this.startProfile(account, false, running);
      if (running.chrome.native && !authorization) {
        throw new FactoryError("BROWSER_NATIVE_AUTHORIZATION_ACTIVE", "请先关闭此账号的桌面授权标签，再打开新标签页");
      }
      await this.createTarget(running, id, start, authorizationEntry);
      if (!slot) {
        slot = { id, url: publicAddress(start), ...(authorization && { openerId: authorization.openerId }) };
        account.tabs.push(slot);
        this.save();
      }
      return { ...slot, title: "" };
    }));
  }

  private async createTarget(running: RunningAccount, id: string, url: string, authorizationEntry = false): Promise<void> {
    const { targetId } = await running.chrome.send<{ targetId: string }>("Target.createTarget", { url });
    running.tabs.set(id, { targetId, ...(authorizationEntry && { unopenedAuthorization: url }) });
  }

  async closeTab(accountId: string, tabId: string, token?: string): Promise<void> {
    const account = this.account(accountId);
    return this.serial(accountId, "", () => this.serial(accountId, tabId, async () => {
      if (token !== undefined) this.lease(accountId, tabId, token);
      const running = await this.profile(account);
      const slot = account.tabs.findIndex(tab => tab.id === tabId);
      if (slot < 0) throw tabMissing();
      const live = running.tabs.get(tabId);
      await live?.loginWatch?.close();
      if (live && (await running.chrome.targets(tabId)).some(target => target.targetId === live.targetId)) {
        const result = await running.chrome.send<{ success: boolean }>("Target.closeTarget", { targetId: live.targetId });
        if (!result.success) throw new FactoryError("BROWSER_TAB_CLOSE_FAILED", "标签页未能关闭");
      }
      running.tabs.delete(tabId);
      this.leases.delete(this.key(accountId, tabId));
      this.privateProjections.delete(this.key(accountId, tabId));
      this.nativeHandoffs.delete(this.key(accountId, tabId));
      if (this.removeTab(account, tabId)) this.save();
    }));
  }

  async closeAuthorizationTabs(accountId: string, rootId: string, authorizationId: string): Promise<void> {
    const account = this.records.find(record => record.id === accountId);
    if (!account) return;
    this.returnAuthorization(accountId, authorizationId);
    const running = await this.profiles.get(accountId)?.catch(() => undefined);
    const related = new Set([rootId]);
    while (true) {
      if (running?.chrome.alive) await this.listTabs(account, running);
      for (const tab of account.tabs) if (tab.openerId && related.has(tab.openerId)) related.add(tab.id);
      const slot = account.tabs.filter(tab => related.has(tab.id)).at(-1);
      if (!slot) return;
      await this.serial(accountId, slot.id, async () => {
        const key = this.key(accountId, slot.id);
        this.leases.delete(key);
        this.privateProjections.delete(key);
        this.nativeHandoffs.delete(key);
        const live = running?.tabs.get(slot.id);
        await live?.loginWatch?.close();
        if (live && running?.chrome.alive) {
          // Closing through the browser target discards pending JavaScript dialogs with the page.
          const closed = await running.chrome.send<{success: boolean}>("Target.closeTarget", {targetId:live.targetId})
            .catch(async error => {
              if (running.chrome.alive && (await running.chrome.targets()).some(target => target.targetId === live.targetId)) throw error;
              return {success:true};
            });
          if (!closed.success && (await running.chrome.targets()).some(target => target.targetId === live.targetId)) {
            throw new FactoryError("BROWSER_TAB_CLOSE_FAILED", "标签页未能关闭");
          }
        }
        running?.tabs.delete(slot.id);
        running?.chrome.clearDialog(slot.id);
        if (this.removeTab(account, slot.id)) this.save();
      });
    }
  }

  private key(accountId: string, tabId: string): string {
    return accountId + "/" + tabId;
  }

  private serial<T>(accountId: string, tabId: string, work: () => Promise<T>): Promise<T> {
    const key = this.key(accountId, tabId);
    const prior = this.actions.get(key);
    const next = (prior ?? Promise.resolve()).catch(() => undefined).then(work).finally(() => {
      if (this.actions.get(key) === next) this.actions.delete(key);
    });
    this.actions.set(key, next);
    return next;
  }

  async claim(accountId: string, tabId: string, owner: BrowserOwner, takeover = false, projectionOwner?: string, workbench?: () => Promise<boolean>): Promise<BrowserLease> {
    return this.serial(accountId, tabId, async () => {
      const account = this.account(accountId);
      const slot = account.tabs.find(tab => tab.id === tabId);
      if (!slot) throw tabMissing();
      if (slot.humanHold && !workbench) throw tabBusy();
      if (!owner.id || owner.id.length > 192 || !["human", "agent", "script", "captcha"].includes(owner.kind)) throw tabBusy();
      const origins = owner.origins?.map(origin => origin === "*" ? "*" : new URL(browserAddress(origin, this.options.allowLoopback)).origin);
      if (owner.kind !== "human" && !origins?.length) throw new FactoryError("BROWSER_ORIGIN_REQUIRED", "网页任务缺少已授权站点");
      const key = this.key(accountId, tabId);
      this.checkProjectionAccess(accountId, tabId, projectionOwner);
      if (this.nativeHandoffs.has(key)) throw tabBusy();
      const current = this.leases.get(key);
      const sameOwner = current?.owner.kind === owner.kind && current.owner.id === owner.id
        && current.projectionOwner === projectionOwner
        && JSON.stringify(current.owner.origins) === JSON.stringify(origins);
      const now = this.clock.now().getTime();
      if (current && !sameOwner && current.expiresAt > now && (!takeover || owner.kind !== "human" || current.owner.kind === "human")) {
        throw tabBusy();
      }
      if (workbench) {
        if (owner.kind !== "human" || !takeover || !await workbench()) throw tabBusy();
        await this.clearPressed(key, accountId, tabId);
        this.checkProjectionAccess(accountId, tabId, projectionOwner);
        if (!await workbench()) throw tabBusy();
        slot.humanHold = true;
        this.save();
      }
      const lease = { token: !workbench && sameOwner && current && current.expiresAt > now ? current.token : randomUuid(),
        owner: { ...owner, origins }, expiresAt: now + leaseDuration };
      this.leases.set(key, { ...lease, projectionOwner });
      if (!sameOwner) this.changed("access");
      return structuredClone(lease);
    });
  }

  controlStatus(accountId: string, tabId: string) {
    const current = this.leases.get(this.key(accountId, tabId));
    if (current && current.expiresAt > this.clock.now().getTime()) return current.owner.kind;
    return this.records.find(account => account.id === accountId)?.tabs.find(tab => tab.id === tabId)?.humanHold ? "paused" : "free";
  }

  checkHumanControl(accountId: string, tabId: string, token: string) {
    if (this.lease(accountId, tabId, token).owner.kind !== "human") throw tabBusy();
  }

  private async clearPressed(key: string, accountId: string, tabId: string) {
    const held = this.heldInputs.get(key);
    if (!held?.size) return;
    const { chrome, sessionId, live } = await this.resolveTarget(accountId, tabId);
    for (const [id, release] of held) {
      await browserInput(chrome, sessionId, release, live.inputScale);
      held.delete(id);
    }
    this.heldInputs.delete(key);
  }

  async finishControl(accountId: string, tabId: string, token: string, mode: "clear" | "pause" | "handback",
    current?: () => Promise<boolean>) {
    return this.serial(accountId, tabId, async () => {
      const key = this.key(accountId, tabId);
      const lease = this.leases.get(key);
      if (lease?.token !== token || lease.owner.kind !== "human") throw tabBusy();
      await this.clearPressed(key, accountId, tabId);
      if (mode === "clear") return;
      if (mode === "handback") {
        const { slot } = await this.resolveTarget(accountId, tabId);
        if (!current || !await current()) throw tabBusy();
        this.checkHumanControl(accountId, tabId, token);
        delete slot.humanHold;
        try { this.save(); }
        catch (error) { slot.humanHold = true; throw error; }
      }
      this.release(accountId, tabId, token);
    });
  }

  release(accountId: string, tabId: string, token: string): boolean {
    const key = this.key(accountId, tabId);
    if (this.leases.get(key)?.token !== token) return false;
    this.leases.delete(key);
    this.changed("access");
    return true;
  }

  private lease(accountId: string, tabId: string, token: string): BrowserLease {
    const lease = this.leases.get(this.key(accountId, tabId));
    const now = this.clock.now().getTime();
    if (!lease || lease.token !== token || lease.expiresAt <= now) throw tabBusy();
    this.checkProjectionAccess(accountId,tabId,lease.projectionOwner);
    lease.expiresAt = now + leaseDuration;
    return lease;
  }

  private async resolveTarget(accountId: string, tabId: string) {
    const account = this.account(accountId);
    const slot = account.tabs.find(tab => tab.id === tabId);
    if (!slot) throw tabMissing();
    const running = await this.profile(account);
    const live = running.tabs.get(tabId);
    if (!live) throw tabMissing();
    const info = (await running.chrome.targets(tabId)).find(target => target.targetId === live.targetId);
    if (!info) throw tabMissing();
    if (!live.sessionId) {
      live.sessionId = (await running.chrome.send<{ sessionId: string }>("Target.attachToTarget", { targetId: live.targetId, flatten: true })).sessionId;
      running.chrome.labelSession(live.sessionId, tabId);
    }
    return { chrome: running.chrome, sessionId: live.sessionId, info, slot, live };
  }

  async watchLogin(accountId: string, tabId: string, condition: BrowserCondition, signal?: AbortSignal) {
    return this.serial(accountId, tabId, async () => {
      if (signal?.aborted) return;
      const {chrome, sessionId, live} = await this.resolveTarget(accountId, tabId);
      if (signal?.aborted) return;
      if (live.loginWatch?.active && live.loginWatch.signature === JSON.stringify(condition)) {
        live.loginWatch.retain(signal);
        return;
      }
      await live.loginWatch?.close();
      if (signal?.aborted) return;
      const observer = new BrowserLoginObserver(chrome, sessionId, condition, () => this.changed("document"));
      live.loginWatch = observer;
      observer.retain(signal);
      try { await observer.start(); }
      catch (error) {
        await observer.close();
        if (live.loginWatch === observer) live.loginWatch = undefined;
        throw error;
      }
    });
  }

  async incarnation(accountId: string, tabId: string): Promise<string> {
    return (await this.resolveTarget(accountId, tabId)).info.targetId;
  }

  async focusAuthorization(accountId: string, tabId: string, handoffId = tabId,
    entry?: { url: string; current: () => Promise<boolean> }): Promise<boolean> {
    const account = this.account(accountId);
    return this.serial(accountId, "", () => this.serial(accountId, tabId, async () => {
      let running = await this.profile(account);
      let live = running.tabs.get(tabId);
      const reopened = !running.chrome.native;
      if (!running.chrome.native) {
        if (!this.hasNativeDesktop() || !entry) {
          throw new FactoryError("BROWSER_NATIVE_DESKTOP_UNAVAILABLE", "当前运行环境无法打开 Chrome 桌面");
        }
        if (running.tabs.size > (live ? 1 : 0)) {
          throw new FactoryError("BROWSER_NATIVE_AUTHORIZATION_DEFERRED",
            "此账号还有打开的标签页。可以在 MAO 浏览器中继续，或关闭其他标签页后重试");
        }
        const key = this.key(accountId, tabId);
        const preservePage = live && (
          live.unopenedAuthorization !== entry.url || this.privateProjections.has(key) || this.projections.has(key) ||
          (this.leases.get(key)?.expiresAt ?? 0) > this.clock.now().getTime() || running.chrome.dialogInfo(tabId) ||
          !(await running.chrome.targets(tabId)).some(target => target.targetId === live?.targetId &&
            (target.url === entry.url || target.url === "about:blank"))
        );
        if (preservePage) {
          throw new FactoryError("BROWSER_NATIVE_AUTHORIZATION_DEFERRED", "当前授权页面已在使用，请在 MAO 浏览器中继续");
        }
        if (!await entry.current()) throw tabMissing();
        const address = browserAddress(entry.url, this.options.allowLoopback);
        try {
          running = await this.startProfile(account, true, running);
        } catch {
          if (live && await entry.current()) {
            const fallback = await this.profile(account);
            await this.createTarget(fallback, tabId, address, true);
          }
          throw new FactoryError("BROWSER_NATIVE_DESKTOP_UNAVAILABLE", "当前运行环境无法打开 Chrome 桌面，请在 MAO 浏览器中继续");
        }
        if (!await entry.current()) throw tabMissing();
        await this.createTarget(running, tabId, address, true);
        if (!account.tabs.some(tab => tab.id === tabId)) {
          account.tabs.push({ id: tabId, url: publicAddress(address) });
          this.save();
        }
        live = running.tabs.get(tabId);
      }
      if (!live || entry && !await entry.current()) throw tabMissing();
      await running.chrome.focusNative(live.targetId);
      const key = this.key(accountId, tabId);
      this.leases.delete(key);
      this.nativeHandoffs.set(key, handoffId);
      return reopened;
    }));
  }

  async canFocusAuthorization(accountId: string, tabId: string): Promise<boolean> {
    const running = await this.profiles.get(accountId)?.catch(() => undefined);
    return Boolean(running?.chrome.alive && running.chrome.native && running.tabs.has(tabId));
  }

  async hasLiveAuthorizationTab(accountId: string, tabId: string): Promise<boolean> {
    const running = await this.profiles.get(accountId)?.catch(() => undefined);
    return Boolean(running?.chrome.alive && running.tabs.has(tabId));
  }

  async authorizationNeedsHumanVerification(accountId: string, tabId: string): Promise<boolean> {
    return this.serial(accountId, tabId, async () => {
      const { chrome, sessionId, info } = await this.resolveTarget(accountId, tabId);
      if (!URL.canParse(info.url)) return false;
      const origin = new URL(info.url).origin;
      const result = await browserPageAction(chrome, sessionId, { type: "captcha", settleMs: 0 }, [origin], 1, false, true);
      return result.captcha?.found === true;
    });
  }

  async watchAuthorizationDialog(accountId: string, tabId: string): Promise<ChromeDialogType | undefined> {
    return this.serial(accountId, tabId, async () => {
      const {chrome, sessionId, live} = await this.resolveTarget(accountId, tabId);
      if (!live.dialogWatch) {
        await chrome.send("Page.enable", {}, sessionId);
        live.dialogWatch = true;
      }
      return chrome.dialog(tabId);
    });
  }

  async currentDialog(accountId: string, tabId: string) {
    await this.watchAuthorizationDialog(accountId, tabId);
    return (await this.profiles.get(accountId))?.chrome.dialogInfo(tabId);
  }

  async respondToDialog(accountId:string, tabId:string, dialogId:string, accept:boolean, promptText?:string, current?:()=>Promise<boolean>) {
    return this.serial(accountId,tabId,async()=>{
      const {chrome, sessionId}=await this.resolveTarget(accountId,tabId);
      if (current && !await current()) throw tabBusy();
      const dialog=chrome.dialogInfo(tabId);
      if (!dialog || dialog.id!==dialogId || typeof accept!=="boolean" ||
          (promptText!==undefined && (dialog.type!=="prompt" || typeof promptText!=="string" || promptText.length>4096))) {
        throw new FactoryError("BROWSER_DIALOG_CHANGED","对话框已改变，请检查当前页面");
      }
      await chrome.send("Page.handleJavaScriptDialog",{accept,...(accept && promptText!==undefined ? {promptText} : {})},sessionId);
      // Chrome may replace a dialog immediately, before the command returns.
      if (chrome.dialogInfo(tabId)?.id===dialogId) chrome.clearDialog(tabId);
      this.changed("tabs");
    });
  }

  hasNativeHandoff(accountId: string, handoffId: string): boolean {
    return Array.from(this.nativeHandoffs).some(([key, owner]) => owner === handoffId && key.startsWith(accountId + "/"));
  }

  returnAuthorization(accountId: string, handoffId: string): void {
    for (const [key, owner] of this.nativeHandoffs) {
      if (owner === handoffId && key.startsWith(accountId + "/")) this.nativeHandoffs.delete(key);
    }
  }

  private async viewportTarget(accountId: string, tabId: string, viewport?: Viewport, streaming = false) {
    const target = await this.resolveTarget(accountId, tabId);
    if (viewport) {
      // The workbench panel can be wider than the real Chrome window. Emulating that
      // panel size would make innerWidth exceed outerWidth, which is an impossible
      // browser state and a common bot signal. Clamp the CSS viewport to the window.
      const windowInfo = await target.chrome.send<{ windowId: number; bounds: { width: number; height: number; windowState?: string } }>(
        "Browser.getWindowForTarget", { targetId: target.info.targetId });
      const bounds = windowInfo.bounds;
      if (bounds.windowState !== "minimized" && bounds.width > 0 && bounds.height > 0) {
        viewport = {
          width: Math.max(1, Math.min(viewport.width, bounds.width - 20)),
          height: Math.max(1, Math.min(viewport.height, bounds.height - 100)),
          scale: viewport.scale,
        };
      }
    }
    const inputScale = streaming && viewport ? viewport.scale : 1;
    const previous=target.live.viewport;
    if (viewport && (previous?.width !== viewport.width || previous?.height !== viewport.height || previous?.scale !== viewport.scale || target.live.inputScale !== inputScale)) {
      await target.chrome.send("Emulation.setDeviceMetricsOverride", {width:viewport.width, height:viewport.height,
        deviceScaleFactor:viewport.scale, mobile:false, scale:inputScale, dontSetVisibleSize:streaming}, target.sessionId);
      if (streaming) await target.chrome.send("Emulation.setVisibleSize", {width:Math.round(viewport.width * inputScale),
        height:Math.round(viewport.height * inputScale)}, target.sessionId);
      target.live.inputScale = inputScale;
      target.live.viewport = viewport;
    }
    return target;
  }

  grantsChanged() { this.changed("access"); }

  async beginAuthorizationProjection(accountId: string, tabId: string, owner: string, signal: AbortSignal, authorizationId = owner): Promise<void> {
    return this.serial(accountId,tabId,async()=>{
      signal.throwIfAborted();
      const key = this.key(accountId,tabId);
      const privateView = this.privateProjections.get(key);
      if (privateView && privateView.authorizationId !== authorizationId) throw tabBusy();
      if (!await this.hasLiveAuthorizationTab(accountId,tabId)) throw tabMissing();
      signal.throwIfAborted();
      if (privateView) {
        privateView.owners.add(owner);
        return;
      }
      this.privateProjections.set(key,{ authorizationId, owners:new Set([owner]) });
      this.projections.get(key)?.close();
      this.changed("access");
    });
  }

  endAuthorizationProjection(accountId: string, tabId: string, owner: string): void {
    const key = this.key(accountId,tabId);
    const projection = this.privateProjections.get(key);
    if (!projection?.owners.delete(owner)) return;
    const lease = this.leases.get(key);
    if (lease?.projectionOwner === owner && !this.account(accountId).tabs.find(tab => tab.id === tabId)?.humanHold) this.leases.delete(key);
    if (projection.owners.size) return;
    this.privateProjections.delete(key);
    this.projections.get(key)?.close();
    this.changed("access");
  }

  private checkProjectionAccess(accountId: string, tabId: string, owner?: string): void {
    const projection = this.privateProjections.get(this.key(accountId,tabId));
    if (projection ? !owner || !projection.owners.has(owner) : owner !== undefined) {
      throw new FactoryError("BROWSER_VISUAL_ACCESS_ENDED","此标签页正在处理私人授权");
    }
  }

  async visualSource(accountId:string, tabId:string, origin:string, allowed:()=>Promise<boolean>):Promise<VisualSource> {
    const denied=()=>new FactoryError("BROWSER_VISUAL_ACCESS_ENDED","此标签页的图形观察授权已结束");
    const unrestricted = origin === "*";
    this.checkProjectionAccess(accountId,tabId);
    if (!await allowed()) throw denied();
    const incarnation=await this.incarnation(accountId,tabId);
    const checkBackground=()=>{
      const key=this.key(accountId,tabId);
      const lease=this.leases.get(key);
      if (unrestricted || this.nativeHandoffs.has(key) ||
          (lease && (lease.owner.kind==="human" || lease.owner.kind==="captcha") &&
            lease.expiresAt>this.clock.now().getTime())) throw denied();
    };
    const within=async(background?:true)=>{
      this.checkProjectionAccess(accountId,tabId);
      if (!await allowed()) throw denied();
      const target=await this.resolveTarget(accountId,tabId);
      if (target.info.targetId !== incarnation || (!unrestricted && new URL(target.info.url).origin !== origin)) throw denied();
      if (background) checkBackground();
      return target;
    };
    return {
      check:async background=>{await within(background);},
      // Read-only projection of the granted document. A foreground action owns
      // its own lease and never competes with a background lease for the tab.
      snapshot:()=>this.serial(accountId,tabId,async()=>{
        const {chrome,sessionId}=await within(true);
        let document="";
        const {layout,...page}=await browserPageAction(chrome,sessionId,
          {type:"snapshot",geometry:true,layout:true},[origin],1,false,false,async frame=>{
            if(new URL(frame.url).origin!==origin || !frame.loaderId)throw denied();
            document=frame.loaderId;
          });
        await within(true);
        return {page:{...page,url:publicAddress(page.url)},document,layout};
      }),
      currentDocument:async()=>{
        const {chrome,sessionId}=await within();
        const {frameTree}=await chrome.send("Page.getFrameTree",{},sessionId);
        const {url,loaderId}=frameTree.frame;
        if(!loaderId || (!unrestricted && new URL(url).origin!==origin))throw denied();
        return loaderId as string;
      },
      capture:(background,purpose)=>this.serial(accountId,tabId,async()=>{
        const {chrome,sessionId}=await within(background);
        const document=async()=>{
          const {frameTree}=await chrome.send("Page.getFrameTree",{},sessionId);
          const frame=frameTree.frame;
          if ((!unrestricted && new URL(frame.url).origin !== origin) || !frame.loaderId) throw denied();
          return frame.loaderId as string;
        };
        const before=await document();
        let navigated=false;
        const unlisten=chrome.onEvent((method,params)=>{
          if (method==="Target.targetInfoChanged" && params.targetInfo.targetId===incarnation &&
              !unrestricted && new URL(params.targetInfo.url || "about:blank").origin !== origin) navigated=true;
        });
        try {
          const {data}=await chrome.send("Page.captureScreenshot",{
            format:"png",captureBeyondViewport:false,...(purpose==="perception" && {optimizeForSpeed:true}),
          },sessionId);
          if (before!==await document() || navigated || !await allowed()) throw denied();
          this.checkProjectionAccess(accountId,tabId);
          if (background) checkBackground();
          return Buffer.from(data,"base64");
        } finally {unlisten();}
      }),
      captureWithCaptcha:(options={})=>this.serial(accountId,tabId,async()=>{
        const {chrome,sessionId}=await within();
        const document=async()=>{
          const {frameTree}=await chrome.send("Page.getFrameTree",{},sessionId);
          const frame=frameTree.frame;
          if ((!unrestricted && new URL(frame.url).origin !== origin) || !frame.loaderId) throw denied();
          return frame.loaderId as string;
        };
        const before=await document();
        let navigated=false;
        const unlisten=chrome.onEvent((method,params)=>{
          if (method==="Target.targetInfoChanged" && params.targetInfo.targetId===incarnation &&
              !unrestricted && new URL(params.targetInfo.url || "about:blank").origin !== origin) navigated=true;
        });
        try {
          const scan=await browserPageAction(chrome,sessionId,{type:"captcha",settleMs:300,deep:true},[origin],1,true).catch(()=>undefined);
          const captcha:CaptchaScan|undefined=scan?.captcha;
          let clip:{x:number;y:number;width:number;height:number;scale:number}|undefined;
          let cssWidth=0, cssHeight=0, originX=0, originY=0, scrollY=0;
          let region:"captcha"|undefined;
          if (options.region==="captcha" && captcha?.found) {
            const area=captcha.itemBox ?? captcha.box;
            if (area && area.width>=2 && area.height>=2) {
              clip={x:Math.max(0,area.x+captcha.viewport.scrollX),y:Math.max(0,area.y+captcha.viewport.scrollY),
                width:area.width,height:area.height,scale:1};
              cssWidth=area.width; cssHeight=area.height; originX=area.x; originY=area.y;
              scrollY=captcha.viewport.scrollY; region="captcha";
            }
          }
          if (!clip) {
            const layout=await chrome.send<{cssVisualViewport:{clientWidth:number;clientHeight:number;pageY?:number}}>("Page.getLayoutMetrics",{},sessionId);
            const viewport=layout.cssVisualViewport;
            cssWidth=Math.max(1,Math.round(viewport.clientWidth||1280));
            cssHeight=Math.max(1,Math.round(viewport.clientHeight||800));
            scrollY=Math.round(viewport.pageY ?? captcha?.viewport.scrollY ?? 0);
            clip={x:0,y:scrollY,width:cssWidth,height:cssHeight,scale:1};
          }
          const {data}=await chrome.send<{data:string}>("Page.captureScreenshot",{format:"png",fromSurface:true,clip,captureBeyondViewport:region==="captcha"},sessionId);
          if (before!==await document() || navigated || !await allowed()) throw denied();
          this.checkProjectionAccess(accountId,tabId);
          return {bytes:Buffer.from(data,"base64"),cssWidth,cssHeight,originX,originY,scrollY,
            ...(region ? {region} : {}), ...(captcha ? {captcha} : {})};
        } finally {unlisten();}
      }),
      subscribe:async(consumer,signal)=>{await within();return this.subscribeFrames(accountId,tabId,undefined,consumer,signal);},
      onAccessChange:listener=>this.subscribe(kind=>{if (kind!=="document") listener();}),
    };
  }

  async subscribeFrames(accountId:string, tabId:string, viewport:Viewport|undefined, consumer:FrameConsumer, signal:AbortSignal, owner?:string) {
    return this.serial(accountId,tabId,async()=>{
      signal.throwIfAborted();
      this.checkProjectionAccess(accountId,tabId,owner);
      const key=this.key(accountId,tabId);
      const privateView = this.privateProjections.get(key);
      if (privateView) {
        privateView.viewport ??= viewport;
        viewport = privateView.viewport;
      }
      const target=await this.viewportTarget(accountId,tabId,viewport,true);
      if (viewport && !this.projections.has(key)) await target.chrome.send("Page.bringToFront",{},target.sessionId);
      signal.throwIfAborted();
      this.checkProjectionAccess(accountId,tabId,owner);
      let projection=this.projections.get(key);
      if (!projection) {
        const {chrome,info,sessionId}=target;
        projection=new SharedProjection((cancel,quality)=>chrome.screencast(info.targetId,cancel,{quality,everyNthFrame:1,maxWidth:2304,maxHeight:1600},tabId,false),
          async()=>{
            const {data}=await chrome.send("Page.captureScreenshot",{format:"png",captureBeyondViewport:false},sessionId);
            return Buffer.from(data,"base64");
          },()=>{ if (this.projections.get(key)===projection) this.projections.delete(key); },this.clock);
        this.projections.set(key,projection);
      }
      const handle=projection.subscribe(consumer);
      const stop=()=>{signal.removeEventListener("abort",stop);handle.stop();};
      signal.addEventListener("abort",stop,{once:true});
      return {stop,pressure:handle.pressure};
    });
  }

  async screencast(accountId: string, tabId: string, viewport: Viewport | undefined, signal: AbortSignal) {
    return this.serial(accountId, tabId, async () => {
      this.checkProjectionAccess(accountId,tabId);
      const { chrome, info } = await this.viewportTarget(accountId, tabId, viewport, true);
      const stop = new AbortController();
      const key = this.key(accountId,tabId);
      const unsubscribe = this.subscribe(() => {
        if (this.privateProjections.has(key)) stop.abort();
      });
      try {
        const stream = await chrome.screencast(info.targetId,AbortSignal.any([signal,stop.signal]),undefined,tabId,!!viewport);
        const reader = stream.getReader();
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const chunk = await reader.read();
              if (chunk.done || stop.signal.aborted) {
                unsubscribe();
                controller.close();
              } else controller.enqueue(chunk.value);
            } catch (error) {
              unsubscribe();
              controller.error(error);
            }
          },
          cancel() {
            unsubscribe();
            return reader.cancel();
          },
        });
      } catch (error) {
        unsubscribe();
        throw error;
      }
    });
  }

  async capture(accountId: string, tabId: string, viewport?: Viewport): Promise<{ bytes: Uint8Array; width: number; height: number }> {
    return this.serial(accountId, tabId, async () => {
      this.checkProjectionAccess(accountId,tabId);
      const { chrome, sessionId } = await this.viewportTarget(accountId, tabId, viewport);
      const layout = await chrome.send<{ cssVisualViewport: { clientWidth: number; clientHeight: number } }>("Page.getLayoutMetrics", {}, sessionId);
      const { data } = await chrome.send<{ data: string }>("Page.captureScreenshot", { format: "png", optimizeForSpeed: true, captureBeyondViewport: false }, sessionId);
      return { bytes: Buffer.from(data, "base64"), width: layout.cssVisualViewport.clientWidth, height: layout.cssVisualViewport.clientHeight };
    });
  }

  async observe(accountId: string, tabId: string, condition?: BrowserCondition, access?: Scope): Promise<BrowserTab & { matches?: boolean }> {
    return this.serial(accountId, tabId, async () => {
      const { chrome, sessionId, info, slot } = await this.resolveTarget(accountId, tabId);
      if (access) checkOrigin(info.url, access.origins, true);
      const tab = this.publicTab(slot, info);
      if (tab.url !== "about:blank" && tab.url !== slot.url) {
        slot.url = tab.url;
        this.save();
      }
      if (!condition) return tab;
      if (!info.url.startsWith(condition.origin + "/")) return { ...tab, matches: false };
      const observed = await browserPageAction(chrome, sessionId, { type: "probe", condition }, [condition.origin]);
      return { ...tab, matches: observed.matches === true };
    });
  }

  private publicTab(slot: TabSlot, info: ChromeTarget): BrowserTab {
    return { id: slot.id, openerId: slot.openerId, url: publicAddress(info.url), title: pageTitle(info.title) };
  }

  async input(accountId: string, tabId: string, token: string, input: BrowserInput, guard?: () => Promise<boolean>, owner?: string): Promise<void> {
    return this.serial(accountId, tabId, async () => {
      this.checkProjectionAccess(accountId,tabId,owner);
      if (guard && !await guard()) throw tabBusy();
      if (this.lease(accountId, tabId, token).owner.kind !== "human") throw tabBusy();
      const { chrome, sessionId, live } = await this.resolveTarget(accountId, tabId);
      if (input.type === "mouse" && input.normalized) {
        const viewport = live.viewport ?? (await chrome.send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(
          "Page.getLayoutMetrics", {}, sessionId)).cssLayoutViewport;
        const width = "width" in viewport ? viewport.width : viewport.clientWidth;
        const height = "height" in viewport ? viewport.height : viewport.clientHeight;
        input = { ...input, normalized: false, x: input.x * width, y: input.y * height };
      }
      if (guard && !await guard()) throw tabBusy();
      this.checkProjectionAccess(accountId,tabId,owner);
      if (this.lease(accountId, tabId, token).owner.kind !== "human") throw tabBusy();
      if (input.type !== "mouse" || input.action !== "move") live.unopenedAuthorization = undefined;
      const key = this.key(accountId, tabId);
      const held = this.heldInputs.get(key) ?? new Map<string, BrowserInput>();
      this.heldInputs.set(key, held);
      await browserInput(chrome, sessionId, input, live.inputScale);
      if (input.type === "key" || input.type === "mouse" || input.type === "pointer") {
        const id = input.type === "key" ? "key/" + (input.code || input.key) : input.type + "/" + (input.button ?? "left");
        if (input.action === "down") held.set(id, { ...input, action: "up", modifiers: 0, ...(input.type !== "key" && { buttons: 0 }) });
        if (input.action === "up" || input.action === "cancel") held.delete(id);
      } else if (input.type === "touch") {
        if (input.action === "start") held.set("touch", { type: "touch", action: "cancel", points: [] });
        if (input.action === "end" || input.action === "cancel") held.delete("touch");
      }
    });
  }

  async navigate(accountId: string, tabId: string, url: string, token: string): Promise<BrowserActionResult> {
    return this.perform(accountId, tabId, token, { type: "navigate", url });
  }

  private transferDirectory(): string {
    const directory = join(this.options.root, "transfers");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return directory;
  }

  private transfer(input: unknown): BrowserTransfer {
    if (typeof input !== "string" || !/^[A-Za-z0-9-]{20,80}$/.test(input)) {
      throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件句柄无效");
    }
    const transfer = this.transfers.get(input);
    if (!transfer || !transfer.complete) throw new FactoryError("BROWSER_FILE_MISSING", "浏览器文件句柄不存在或尚未完成");
    return transfer;
  }

  /** Stage files from the workbench mailbox or an authorized local source. */
  fileStage(...args: unknown[]): Record<string, unknown> {
    const raw = (args.length === 1 ? args[0] : args[3]) as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件参数无效");
    const phase = raw.phase;
    if (phase === "start") {
      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "upload.bin";
      const mimeType = typeof raw.mimeType === "string" ? raw.mimeType.slice(0, 160) : "application/octet-stream";
      const size = Number(raw.size);
      if (!Number.isSafeInteger(size) || size < 0 || size > 128 * 1024 * 1024 || /[\\/\u0000-\u001f]/.test(name)) {
        throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件大小或名称无效");
      }
      const id = "file-" + randomUuid();
      const path = join(this.transferDirectory(), id + ".part");
      writeFileSync(path, Buffer.alloc(0), { flag: "wx", mode: 0o600 });
      this.transfers.set(id, { id, path, name, mimeType, size, received: 0, complete: false });
      return { transferId: id, size, received: 0 };
    }
    if (phase === "chunk") {
      const transfer = this.transfers.get(String(raw.transferId ?? ""));
      const offset = Number(raw.offset);
      if (!transfer || transfer.complete || !Number.isSafeInteger(offset) || offset !== transfer.received || typeof raw.base64 !== "string") {
        throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件分块无效");
      }
      const bytes = Buffer.from(raw.base64, "base64");
      if (!bytes.length && transfer.size !== transfer.received || transfer.received + bytes.length > transfer.size) {
        throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件分块大小无效");
      }
      appendFileSync(transfer.path, bytes);
      transfer.received += bytes.length;
      return { transferId: transfer.id, received: transfer.received };
    }
    if (phase === "complete") {
      const transfer = this.transfers.get(String(raw.transferId ?? ""));
      if (!transfer || transfer.complete || transfer.received !== transfer.size || statSync(transfer.path).size !== transfer.size) {
        throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件尚未完整上传");
      }
      transfer.complete = true;
      return { id: transfer.id, name: transfer.name, mimeType: transfer.mimeType, size: transfer.size };
    }
    if (raw.kind === "inline" && typeof raw.base64 === "string") {
      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "upload.bin";
      const bytes = Buffer.from(raw.base64, "base64");
      if (bytes.length > 128 * 1024 * 1024 || /[\\/\u0000-\u001f]/.test(name)) throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件无效");
      const id = "file-" + randomUuid();
      const path = join(this.transferDirectory(), id + ".part");
      writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
      this.transfers.set(id, { id, path, name, mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "application/octet-stream", size: bytes.length, received: bytes.length, complete: true });
      return { id, name, mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "application/octet-stream", size: bytes.length };
    }
    if (raw.kind === "path" && typeof raw.path === "string") {
      const source = raw.path;
      const info = statSync(source);
      if (!info.isFile() || info.size > 128 * 1024 * 1024) throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件路径无效");
      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : source.split(/[\\/]/).at(-1) ?? "upload.bin";
      const id = "file-" + randomUuid();
      const path = join(this.transferDirectory(), id + ".part");
      copyFileSync(source, path);
      this.transfers.set(id, { id, path, name, mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "application/octet-stream", size: info.size, received: info.size, complete: true });
      return { id, name, mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "application/octet-stream", size: info.size };
    }
    if (typeof raw.fileHandle === "string") return { id: this.transfer(raw.fileHandle).id };
    throw new FactoryError("BROWSER_FILE_INVALID", "浏览器文件暂存操作无效");
  }

  async fileUpload(accountId: string, tabId: string, token: string, input: Record<string, unknown>): Promise<unknown> {
    const handles = Array.isArray(input.files) ? input.files : input.fileHandle === undefined ? [] : [input.fileHandle];
    if (!handles.length || handles.some(handle => typeof handle !== "string")) throw new FactoryError("BROWSER_FILE_INVALID", "浏览器上传缺少文件");
    const files = handles.map(handle => this.transfer(handle).path);
    const nodeId = Number.isSafeInteger(input.nodeId) ? Number(input.nodeId) : Number.isSafeInteger(input.backendNodeId) ? Number(input.backendNodeId) : undefined;
    const target = await this.resolveTarget(accountId, tabId);
    let resolvedNode = nodeId;
    if (resolvedNode === undefined) {
      const document = await target.chrome.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 1 }, target.sessionId);
      const found = await target.chrome.send<{ nodeId: number }>("DOM.querySelector", { nodeId: document.root.nodeId, selector: "input[type=file]" }, target.sessionId);
      resolvedNode = found.nodeId;
    }
    if (!resolvedNode) throw new FactoryError("BROWSER_ELEMENT_UNAVAILABLE", "找不到文件输入控件");
    return this.perform(accountId, tabId, token, { type: "cdp", method: "DOM.setFileInputFiles", params: { nodeId: resolvedNode, files } });
  }

  async fileDownload(accountId: string, tabId: string, token: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.serial(accountId, tabId, async () => {
      const lease = this.lease(accountId, tabId, token);
      const target = await this.resolveTarget(accountId, tabId);
      const path = this.transferDirectory();
      await target.chrome.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path }, undefined);
      return { downloadPath: path, origin: lease.owner.origins ?? ["*"] , ...input };
    });
  }

  async cdpSubscribe(accountId: string, tabId: string, token: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.serial(accountId, tabId, async () => {
      this.lease(accountId, tabId, token);
      const target = await this.resolveTarget(accountId, tabId);
      const methods = Array.isArray(input.methods) ? new Set(input.methods.filter((value): value is string => typeof value === "string")) : undefined;
      const waitMs = Number.isFinite(Number(input.waitMs)) ? Math.max(0, Math.min(10_000, Number(input.waitMs))) : 250;
      const events: Array<{ method: string; params: Record<string, unknown> }> = [];
      const unsubscribe = target.chrome.subscribe((method, params, session) => {
        if (session !== undefined && session !== target.sessionId) return;
        if (methods && !methods.has(method)) return;
        if (events.length < 256) events.push({ method, params });
      });
      await new Promise<void>(resolve => setTimeout(resolve, waitMs));
      unsubscribe();
      return { events, nextCursor: String(events.length) };
    });
  }

  async cdp(accountId: string, tabId: string, token: string, input: Record<string, unknown>): Promise<unknown> {
    const lease = this.lease(accountId, tabId, token);
    return performBrowserCapability(this, accountId, tabId, token, "browser.cdp.send", input, { origins: lease.owner.origins, allowBrowserScope: lease.owner.kind === "human" });
  }

  async scriptEvaluate(accountId: string, tabId: string, token: string, input: Record<string, unknown>): Promise<unknown> {
    return performBrowserCapability(this, accountId, tabId, token, "browser.script.evaluate", input);
  }

  async clipboard(accountId: string, tabId: string, token: string, input: Record<string, unknown>): Promise<unknown> {
    const operation = input.action === "write" ? "browser.clipboard.write" : "browser.clipboard.read";
    return performBrowserCapability(this, accountId, tabId, token, operation, input);
  }

  async permission(accountId: string, tabId: string, token: string, input: Record<string, unknown>): Promise<unknown> {
    const operation = input.operation === "grant" ? "browser.permission.grant" : input.operation === "reset" ? "browser.permission.reset" : "browser.permission.get";
    return performBrowserCapability(this, accountId, tabId, token, operation, input, { allowBrowserScope: true });
  }

  async target(accountId: string, tabId: string, token: string, input: Record<string, unknown>): Promise<unknown>;
  async target(accountId: string, tabId: string, tokenOrInput?: string | Record<string, unknown>, input?: Record<string, unknown>): Promise<unknown> {
    if (typeof tokenOrInput === "string") {
      const lease = this.lease(accountId, tabId, tokenOrInput);
      return performBrowserCapability(this, accountId, tabId, tokenOrInput, "browser.target." + String(input?.operation ?? "list"), input ?? {}, { origins: lease.owner.origins, allowBrowserScope: true });
    }
    const account = this.account(accountId);
    const slot = account.tabs.find(tab => tab.id === tabId);
    if (!slot) throw tabMissing();
    const running = await this.profile(account);
    const live = running.tabs.get(tabId);
    if (!live) throw tabMissing();
    const info = (await running.chrome.targets(tabId)).find(target => target.targetId === live.targetId);
    if (!info) throw tabMissing();
    if (!live.sessionId) {
      live.sessionId = (await running.chrome.send<{ sessionId: string }>("Target.attachToTarget", { targetId: live.targetId, flatten: true })).sessionId;
      running.chrome.labelSession(live.sessionId, tabId);
    }
    return { chrome: running.chrome, sessionId: live.sessionId, info, slot, live };
  }

  async perform(accountId: string, tabId: string, token: string, action: BrowserAction,
    checkDocument?: BrowserDocumentCheck, beforeInput?: (phase: "prepare" | "dispatch") => void): Promise<BrowserActionResult> {
    // A conditional execution driver can use only bound selector actions.
    if (beforeInput && (!checkDocument || !["click", "fill", "press"].includes(action.type)
      || !("selector" in action) || !action.selector)) throw new FactoryError("BROWSER_INPUT_INVALID", "需要可复验的浏览器目标");
    const execute = () => this.serial(accountId, tabId, async () => {
      const lease = this.lease(accountId, tabId, token);
      if (lease.owner.kind !== "human") this.checkProjectionAccess(accountId, tabId);
      const origins = lease.owner.kind === "human" ? undefined : lease.owner.origins;
      const address = action.type === "navigate" ? browserAddress(action.url, this.options.allowLoopback) : undefined;
      if (address && origins) checkOrigin(address, origins);
      const { chrome, sessionId, info, slot, live } = await this.resolveTarget(accountId, tabId);
      if (action.type === "cdp") {
        const scope = browserCdpMethodScope(action.method);
        if (scope === "unknown") throw new FactoryError("BROWSER_CDP_SCOPE_FORBIDDEN", "未知 CDP 方法需要明确的能力授权");
        if (scope === "browser" && lease.owner.kind !== "human" && action.scope !== "browser") {
          throw new FactoryError("BROWSER_CDP_SCOPE_FORBIDDEN", "浏览器级 CDP 方法需要显式能力授权");
        }
        if (scope === "target" && lease.owner.kind !== "human" && action.scope !== "target") {
          throw new FactoryError("BROWSER_CDP_SCOPE_FORBIDDEN", "目标级 CDP 方法需要显式能力授权");
        }
        if (action.method === "Page.navigate" && origins) {
          const targetUrl = action.params?.url;
          if (typeof targetUrl !== "string") throw new FactoryError("BROWSER_INPUT_INVALID", "导航地址无效");
          checkOrigin(browserAddress(targetUrl, this.options.allowLoopback), origins);
        }
      }
      if (["navigate", "click", "fill", "press", "captchaOpen", "captchaCommit", "captchaFill", "clickAt", "drag"].includes(action.type)
        || action.type === "cardControl" && action.activate) live.unopenedAuthorization = undefined;
      if (origins) checkOrigin(info.url, origins, action.type === "navigate" || action.type === "waitFor");
      if (action.type === "navigate") {
        if (!address) throw new FactoryError("BROWSER_INPUT_INVALID", "浏览器网址格式无效");
        const response = await chrome.send<{ errorText?: string }>("Page.navigate", { url: address }, sessionId);
        if (response.errorText && response.errorText !== "net::ERR_ABORTED") throw new FactoryError("BROWSER_NAVIGATION_FAILED", "Chrome 无法打开此页面");
        slot.url = publicAddress(address);
        this.save();
        return { url: slot.url, title: "" };
      }
      const fence = beforeInput && ((phase: "prepare" | "dispatch") => {
        this.lease(accountId, tabId, token);
        beforeInput(phase);
      });
      const response = await browserPageAction(chrome, sessionId, action, origins, live.inputScale, lease.owner.kind === "captcha", false, checkDocument, fence);
      return { ...response, url: publicAddress(response.url) };
    });
    if (action.type !== "waitFor") return execute();
    const milliseconds = typeof action.timeoutMs === "number" && Number.isFinite(action.timeoutMs) ? Math.max(0, Math.min(30_000, action.timeoutMs)) : 5_000;
    const deadline = this.clock.monotonic() + milliseconds / 1000;
    do {
      const result = await execute();
      if (result.matches) return result;
      await this.clock.sleep(0.15);
    } while (this.clock.monotonic() < deadline);
    throw new FactoryError("BROWSER_ELEMENT_TIMEOUT", "等待网页元素超时");
  }
}


