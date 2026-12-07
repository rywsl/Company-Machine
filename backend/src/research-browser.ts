import { lookup as dnsLookup } from "node:dns/promises";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { ManagedBrowser, type BrowserAction, type BrowserActionResult, type BrowserStatus } from "./managed-browser";
import { resolvePublicResearchUrl, type ResearchLookup } from "./foreman-research";
import { FactoryError } from "./legacy/errors";
import { randomUuid, type Clock } from "./legacy/foundation";

export type ResearchBrowserSession = {
  id: string;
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
  browserFactory?: (root: string) => ManagedBrowser;
};

type Session = {
  id: string;
  owner: string;
  root: string;
  accountId: string;
  tabId: string;
  origin: string;
  browser: ManagedBrowser;
  lease: string;
};

const unsupported = () => new FactoryError("BROWSER_INPUT_INVALID", "研究浏览器只支持公开网页观察和交互操作");
const unavailable = (message: string) => new FactoryError("BROWSER_NOT_READY", message);

function pageResult(snapshot: BrowserActionResult, text: BrowserActionResult): ResearchBrowserSession {
  return {
    id: "",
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
  if (!["navigate", "snapshot", "click", "fill", "press", "waitFor", "read"].includes(type)) throw unsupported();
  return value as BrowserAction;
}

export class ResearchBrowserRuntime {
  private readonly sessions = new Map<string, Session>();
  private readonly owners = new Map<string, string>();
  private readonly lookup: ResearchLookup;

  constructor(private readonly options: ResearchBrowserOptions) {
    this.lookup = options.lookup ?? (async hostname => (await dnsLookup(hostname, { all: true, verbatim: true }))
      .map(item => ({ address: item.address, family: item.family as 4 | 6 })));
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
      }, 30_000);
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

  private async snapshot(session: Session): Promise<ResearchBrowserSession> {
    const snapshot = await session.browser.perform(session.accountId, session.tabId, session.lease, { type: "snapshot" });
    const text = await session.browser.perform(session.accountId, session.tabId, session.lease, { type: "read", selector: "body" });
    const result = pageResult(snapshot, text);
    return { ...result, id: session.id };
  }

  private async renewOrigin(session: Session, origin: string) {
    if (origin === session.origin) return;
    session.browser.release(session.accountId, session.tabId, session.lease);
    const lease = await session.browser.claim(session.accountId, session.tabId, {
      kind: "agent", id: session.owner + ":" + session.id, origins: [origin],
    });
    session.origin = origin;
    session.lease = lease.token;
  }

  private async perform(session: Session, action: BrowserAction): Promise<BrowserActionResult> {
    let targetOrigin: string | undefined;
    if (action.type === "navigate") {
      targetOrigin = (await this.publicUrl(action.url)).origin;
      if (targetOrigin !== session.origin) {
        session.browser.release(session.accountId, session.tabId, session.lease);
        const lease = await session.browser.claim(session.accountId, session.tabId, {
          kind: "agent", id: session.owner + ":" + session.id, origins: [session.origin, targetOrigin],
        });
        session.lease = lease.token;
      }
    }
    const result = await session.browser.perform(session.accountId, session.tabId, session.lease, action);
    if (result.url !== "about:blank") {
      const publicResult = await this.publicUrl(result.url);
      await this.renewOrigin(session, publicResult.origin);
    } else if (targetOrigin) {
      await this.renewOrigin(session, targetOrigin);
    }
    return result;
  }

  async open(owner: string, url: string): Promise<ResearchBrowserSession> {
    const target = await this.publicUrl(url);
    const previous = this.owners.get(owner);
    if (previous) await this.close(owner, previous);
    const id = randomUuid();
    const root = join(this.options.root, id);
    const browser = this.options.browserFactory?.(root) ?? new ManagedBrowser({ root, executable: this.options.executable, clock: this.options.clock });
    try {
      await this.ready(browser);
      const accountId = "research";
      browser.createAccount({ id: accountId, name: "研究浏览器" });
      const tab = await browser.openTab(accountId, target.href);
      const lease = await browser.claim(accountId, tab.id, { kind: "agent", id: owner + ":" + id, origins: [target.origin] });
      const session: Session = { id, owner, root, accountId, tabId: tab.id, origin: target.origin, browser, lease: lease.token };
      this.sessions.set(id, session);
      this.owners.set(owner, id);
      return await this.snapshot(session);
    } catch (error) {
      await browser.close().catch(() => undefined);
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
  }

  async observe(owner: string, id: string): Promise<ResearchBrowserSession> {
    return this.snapshot(this.session(owner, id));
  }

  async step(owner: string, id: string, value: unknown): Promise<ResearchBrowserSession> {
    const session = this.session(owner, id);
    const action = browserAction(value);
    await this.perform(session, action);
    return this.snapshot(session);
  }

  async screenshotSource(owner: string, id: string) {
    const session = this.session(owner, id);
    return session.browser.visualSource(session.accountId, session.tabId, session.origin, async () => this.sessions.get(id) === session);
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
    await session.browser.close().catch(() => undefined);
    rmSync(session.root, { recursive: true, force: true, maxRetries: 3 });
    return { closed: true };
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.sessions.values()].map(session => this.close(session.owner, session.id)));
  }
}
