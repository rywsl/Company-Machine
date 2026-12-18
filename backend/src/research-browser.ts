import { join } from "node:path";
import { rmSync } from "node:fs";
import { ManagedBrowser, type BrowserAction, type BrowserActionResult, type BrowserStatus } from "./managed-browser";
import { defaultResearchLookup, resolvePublicResearchUrl, type ResearchLookup } from "./foreman-research";
import { FactoryError } from "./legacy/errors";
import { randomUuid, type Clock } from "./legacy/foundation";
import { browserCdpMethodScope } from "./browser-capabilities";
import type { BrowserDocumentCheck } from "./managed-browser-page";

export const FOREMAN_RESEARCH_BROWSER_START_TIMEOUT_MS = 120_000;
const RESEARCH_BROWSER_PAGE_TIMEOUT_MS = 30_000;

export type ResearchBrowserSession = {
  id: string;
  accountId: string;
  url: string;
  title: string;
  text: string;
  elements?: BrowserActionResult["elements"];
  documentId?: string;
};

export type ResearchBrowserOptions = {
  root: string;
  executable?: string;
  clock?: Clock;
  lookup?: ResearchLookup;
  /** Reuse the browser workbench instance, including its accounts and profiles. */
  browser?: ManagedBrowser;
  browserFactory?: (root: string) => ManagedBrowser;
};

type Session = {
  id: string;
  owner: string;
  anonymousOperator: boolean;
  root: string;
  ownsBrowser: boolean;
  accountId: string;
  tabId: string;
  browser: ManagedBrowser;
  lease: string;
};

const unsupported = () => new FactoryError("BROWSER_INPUT_INVALID", "研究浏览器只支持公开网页观察和交互操作");
const unavailable = (message: string) => new FactoryError("BROWSER_NOT_READY", message);

function pageResult(snapshot: BrowserActionResult, text: BrowserActionResult): ResearchBrowserSession {
  return {
    id: "",
    accountId: "",
    url: snapshot.url,
    title: snapshot.title,
    text: text.text ?? "",
    ...(snapshot.elements ? { elements: snapshot.elements } : {}),
    ...(snapshot.documentId ? { documentId: snapshot.documentId } : {}),
  };
}

function browserAction(value: unknown): BrowserAction {
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof (value as { type?: unknown }).type !== "string") {
    throw unsupported();
  }
  const type = String((value as { type: string }).type);
  if (!["navigate", "snapshot", "click", "fill", "press", "waitFor", "read", "cdp", "script"].includes(type)) throw unsupported();
  if (type === "cdp") {
    const method = (value as { method?: unknown }).method;
    if (typeof method !== "string" || browserCdpMethodScope(method) !== "page") throw unsupported();
  }
  return value as BrowserAction;
}

export class ResearchBrowserRuntime {
  private readonly sessions = new Map<string, Session>();
  private readonly owners = new Map<string, string>();
  private readonly lookup: ResearchLookup;

  constructor(private readonly options: ResearchBrowserOptions) {
    this.lookup = options.lookup ?? defaultResearchLookup;
  }

  private async ready(browser: ManagedBrowser): Promise<void> {
    if (browser.status().state === "disabled") browser.setEnabled(true);
    const current = browser.status();
    if (current.state === "ready") return;
    if (current.state === "failed") throw unavailable(current.error ?? "研究浏览器启动失败");
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const unsubscribe = browser.subscribe(kind => {
        if (kind !== "status") return;
        const status = browser.status();
        if (status.state === "ready") {
          if (timer) clearTimeout(timer);
          unsubscribe();
          resolve();
        } else if (status.state === "failed") {
          if (timer) clearTimeout(timer);
          unsubscribe();
          reject(unavailable(status.error ?? "研究浏览器启动失败"));
        }
      });
      timer = setTimeout(() => {
        unsubscribe();
        reject(unavailable("研究浏览器启动超时"));
      }, FOREMAN_RESEARCH_BROWSER_START_TIMEOUT_MS);
    });
  }

  private session(owner: string, id: string): Session {
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner) throw new FactoryError("BROWSER_SESSION_UNAVAILABLE", "研究浏览器会话不存在或不属于当前轮次");
    return session;
  }

  private async publicUrl(value: string) {
    return resolvePublicResearchUrl(value, this.lookup);
  }

  private sharedAccount(browser: ManagedBrowser, requested?: string): string {
    if (requested !== undefined && (typeof requested !== "string" || requested.trim())) {
      if (typeof requested !== "string" || !requested.trim() || !browser.hasAccount(requested.trim())) {
        throw new FactoryError("BROWSER_ACCOUNT_MISSING", "研究浏览器账号不存在");
      }
      return requested.trim();
    }
    const anonymousId = "research-anonymous";
    if (browser.hasAccount(anonymousId)) return anonymousId;
    return browser.createAccount({ id: anonymousId, name: "研究浏览器（无登录账号）" }).id;
  }

  private async snapshot(session: Session, checkDocument?: BrowserDocumentCheck): Promise<ResearchBrowserSession> {
    await session.browser.perform(session.accountId, session.tabId, session.lease, {
      type: "waitFor", selector: "body", timeoutMs: RESEARCH_BROWSER_PAGE_TIMEOUT_MS,
    }, checkDocument);
    const snapshot = await session.browser.perform(session.accountId, session.tabId, session.lease, { type: "snapshot" }, checkDocument);
    const text = await session.browser.perform(session.accountId, session.tabId, session.lease, { type: "read", selector: "body" }, checkDocument);
    const result = pageResult(snapshot, text);
    return { ...result, id: session.id, accountId: session.accountId };
  }

  private async perform(session: Session, action: BrowserAction): Promise<BrowserActionResult> {
    if (action.type === "navigate") {
      await this.publicUrl(action.url);
    } else if (action.type === "cdp" && action.method === "Page.navigate") {
      const params = action.params && typeof action.params === "object" && !Array.isArray(action.params) ? action.params as Record<string, unknown> : {};
      if (typeof params.url !== "string") throw unsupported();
      await this.publicUrl(params.url);
    }
    return session.browser.perform(session.accountId, session.tabId, session.lease, action);
  }

  async open(owner: string, url: string, requestedAccountId?: string): Promise<ResearchBrowserSession> {
    const target = await this.publicUrl(url);
    const previous = this.owners.get(owner);
    if (previous) await this.close(owner, previous);
    const id = randomUuid();
    const shared = this.options.browser;
    const root = shared ? "" : join(this.options.root, id);
    const browser = shared ?? this.options.browserFactory?.(root) ?? new ManagedBrowser({ root, executable: this.options.executable, clock: this.options.clock });
    const accountId = shared ? this.sharedAccount(browser, requestedAccountId) : "research";
    if (!shared) browser.createAccount({ id: accountId, name: "研究浏览器" });
    let tabId: string | undefined;
    let leaseToken: string | undefined;
    try {
      await this.ready(browser);
      const tab = await browser.openTab(accountId, target.href);
      tabId = tab.id;
      const lease = await browser.claim(accountId, tab.id, { kind: "agent", id: owner + ":" + id, origins: ["*"] });
      leaseToken = lease.token;
      const session: Session = { id, owner, root, ownsBrowser: !shared, accountId, tabId: tab.id, browser, lease: lease.token,
        anonymousOperator: owner.startsWith("operator:") && requestedAccountId === undefined };
      this.sessions.set(id, session);
      this.owners.set(owner, id);
      return await this.snapshot(session);
    } catch (error) {
      this.sessions.delete(id);
      if (this.owners.get(owner) === id) this.owners.delete(owner);
      if (tabId) {
        if (leaseToken) browser.release(accountId, tabId, leaseToken);
        await browser.closeTab(accountId, tabId).catch(() => undefined);
      }
      if (!shared) {
        await browser.close().catch(() => undefined);
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      }
      throw error;
    }
  }

  async observe(owner: string, id: string): Promise<ResearchBrowserSession> {
    return this.snapshot(this.session(owner, id));
  }

  async step(owner: string, id: string, value: unknown): Promise<ResearchBrowserSession & { value?: unknown }> {
    const session = this.session(owner, id);
    const action = browserAction(value);
    // Only the top-level document is covered by the public URL check. Explicit
    // account selection (even by the anonymous profile's ID) stays snapshot-only.
    if (!session.anonymousOperator || action.type !== "script" || action.frameId !== undefined) {
      await this.perform(session, action);
      return this.snapshot(session);
    }
    if (action.maxBytes !== undefined && (!Number.isSafeInteger(action.maxBytes)
      || action.maxBytes < 1024 || action.maxBytes > 4 * 1024 * 1024)) throw unsupported();
    // The Chrome frame is trusted here, unlike a URL or ID supplied by the page script.
    // Check the same document across the script, wait, snapshot and body read.
    let source: { url: string; loaderId: string } | undefined;
    const changed = () => new FactoryError("BROWSER_DOCUMENT_CHANGED", "调研页面已改变，请重新观察并核对上次操作");
    const checkDocument: BrowserDocumentCheck = async frame => {
      const url = frame.url + (frame.urlFragment ?? "");
      if (!source || source.url !== url) await this.publicUrl(url);
      this.session(owner, id);
      if (!frame.loaderId || source && (source.url !== url || source.loaderId !== frame.loaderId)) throw changed();
      source ??= { url, loaderId: frame.loaderId };
    };
    const result = await session.browser.perform(session.accountId, session.tabId, session.lease, action, checkDocument);
    if (!source) throw changed();
    const page = await this.snapshot(session, checkDocument);
    this.session(owner, id);
    return result.value === undefined ? page : { ...page, value: result.value };
  }

  async screenshotSource(owner: string, id: string) {
    const session = this.session(owner, id);
    return session.browser.visualSource(session.accountId, session.tabId, "*", async () => this.sessions.get(id) === session);
  }

  async close(owner: string, id?: string): Promise<{ closed: boolean }> {
    const targetId = id ?? this.owners.get(owner);
    if (!targetId) return { closed: false };
    const session = this.sessions.get(targetId);
    if (!session || session.owner !== owner) return { closed: false };
    this.sessions.delete(targetId);
    if (this.owners.get(owner) === targetId) this.owners.delete(owner);
    session.browser.release(session.accountId, session.tabId, session.lease);
    await session.browser.closeTab(session.accountId, session.tabId).catch(() => undefined);
    if (session.ownsBrowser) {
      await session.browser.close().catch(() => undefined);
      rmSync(session.root, { recursive: true, force: true, maxRetries: 3 });
    }
    return { closed: true };
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.sessions.values()].map(session => this.close(session.owner, session.id)));
  }
}
