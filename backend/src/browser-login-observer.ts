import type { ChromeSession } from "./chrome-session";
import type { BrowserCondition } from "./managed-browser-page";
import { FactoryError } from "./legacy/errors";
import { randomUuid } from "./legacy/foundation";

type Transport = Pick<ChromeSession, "send" | "onEvent">;

/** A document-scoped binding with explicit context discovery, without enabling Runtime events. */
export class BrowserLoginObserver {
  readonly signature: string;
  private readonly world = randomUuid();
  private readonly binding = "_" + randomUuid().replaceAll("-", "");
  private readonly owners = new Map<AbortSignal, () => void>();
  private persistent = false;
  private stopped = false;
  private revision = 0;
  private context?: number;
  private installed = false;
  private pending?: Promise<void>;
  private closing?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private unlisten: () => void;

  constructor(private chrome: Transport, private sessionId: string, condition: BrowserCondition,
    private changed: () => void) {
    this.signature = JSON.stringify(condition);
    this.unlisten = chrome.onEvent((method, params, session) => {
      if (method === "disconnected" || (method === "Target.detachedFromTarget" && params.sessionId === sessionId)) {
        void this.close();
        return;
      }
      if (session !== sessionId || this.stopped) return;
      if (method === "Runtime.bindingCalled" && params.name === this.binding && params.executionContextId === this.context
        && ["absent", "other", "matched"].includes(params.payload)) this.changed();
      if (method === "Page.frameNavigated" && !params.frame.parentId) {
        this.revision++;
        this.context = undefined;
        this.installed = false;
        this.refresh();
      }
      if ((!this.installed && ["Page.domContentEventFired", "Page.loadEventFired"].includes(method))
        || method === "Page.javascriptDialogClosed") this.refresh();
    });
  }

  get active() { return !this.stopped; }

  retain(signal?: AbortSignal) {
    if (this.stopped || signal?.aborted) return;
    if (!signal) this.persistent = true;
    else if (!this.owners.has(signal)) {
      const abort = () => {
        this.owners.delete(signal);
        if (!this.persistent && !this.owners.size) void this.close();
      };
      this.owners.set(signal, abort);
      signal.addEventListener("abort", abort, { once: true });
    }
  }

  async start() {
    if (this.stopped) return;
    await this.chrome.send("Page.enable", {}, this.sessionId);
    await this.install();
  }

  private refresh() {
    if (this.stopped) return;
    clearTimeout(this.retry);
    void this.install().catch(() => {
      // Navigation can destroy a context between discovery and evaluation. Retry until a new document is ready.
      if (!this.stopped) {
        this.retry = setTimeout(() => this.refresh(), 250);
        (this.retry as unknown as { unref?: () => void })?.unref?.();
      }
    });
  }

  private install(): Promise<void> {
    if (this.pending) return this.pending;
    this.pending = this.installDocument().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async installDocument() {
    while (!this.stopped && !this.installed) {
      const revision = this.revision;
      try {
        const { frameTree } = await this.chrome.send("Page.getFrameTree", {}, this.sessionId);
        if (this.stopped) return;
        const { executionContextId } = await this.chrome.send("Page.createIsolatedWorld",
          { frameId: frameTree.frame.id, worldName: this.world }, this.sessionId);
        if (this.stopped) { this.context = executionContextId; return; }
        if (revision !== this.revision) continue;
        this.context = executionContextId;
        // Bind after creating the context. Chrome's automatic binding installation in future contexts needs Runtime.enable.
        await this.chrome.send("Runtime.addBinding", { name: this.binding, executionContextId }, this.sessionId);
        if (this.stopped || revision !== this.revision) continue;
        const result = await this.chrome.send("Runtime.evaluate", {
          contextId: executionContextId, expression: this.source(), returnByValue: true,
        }, this.sessionId);
        if (result.exceptionDetails) throw new FactoryError("BROWSER_OBSERVATION_FAILED", "无法监听登录状态变化");
        if (this.stopped || revision !== this.revision) continue;
        const current = await this.chrome.send("Page.getFrameTree", {}, this.sessionId);
        if (revision !== this.revision || current.frameTree.frame.id !== frameTree.frame.id
          || current.frameTree.frame.loaderId !== frameTree.frame.loaderId) continue;
        this.installed = true;
      } catch (error) {
        if (this.stopped) return;
        if (revision === this.revision) throw error;
      }
    }
  }

  private source() {
    return "(" + function (expected: BrowserCondition, binding: string) {
      const state = globalThis as unknown as Record<string, any>;
      const key = binding + "_observer";
      state[key]?.disconnect();
      delete state[key];
      if (location.origin !== expected.origin || !expected.selector) return;
      let observed = "absent";
      const inspect = () => {
        const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
        let next = "absent";
        for (const element of document.querySelectorAll(expected.selector!)) {
          const bounds = element.getBoundingClientRect(), style = getComputedStyle(element);
          if (!bounds.width || !bounds.height || style.visibility === "hidden" || style.display === "none") continue;
          const text = element instanceof HTMLElement ? element.innerText : element.textContent ?? "";
          if (expected.text === undefined || (expected.exactText ? normalize(text) === normalize(expected.text) : text.trim().includes(expected.text))) {
            next = "matched";
            break;
          }
          next = "other";
        }
        if (next !== observed) state[binding](next);
        observed = next;
      };
      const observer = new MutationObserver(inspect);
      observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
      state[key] = observer;
      inspect();
    }.toString() + ")(" + this.signature + "," + JSON.stringify(this.binding) + ")";
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true;
    this.unlisten();
    clearTimeout(this.retry);
    for (const [signal, abort] of this.owners) signal.removeEventListener("abort", abort);
    this.owners.clear();
    this.closing = (async () => {
      await this.pending?.catch(() => undefined);
      if (this.context !== undefined) {
        const binding = JSON.stringify(this.binding), key = JSON.stringify(this.binding + "_observer");
        await this.chrome.send("Runtime.evaluate", { contextId: this.context,
          expression: `globalThis[${key}]?.disconnect(); delete globalThis[${key}]; delete globalThis[${binding}]` }, this.sessionId).catch(() => undefined);
      }
      await this.chrome.send("Runtime.removeBinding", { name: this.binding }, this.sessionId).catch(() => undefined);
    })();
    return this.closing;
  }
}
