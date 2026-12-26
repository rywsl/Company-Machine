import { randomUuid, type Clock } from "./legacy/foundation";
import type { DesktopControl } from "./crossdesk-local";
import type { ManagedBrowser } from "./managed-browser";

export type BrowserTarget = { account: string; tab?: string };
export const controlPath = ({account, tab}: BrowserTarget) =>
  "/accounts/" + encodeURIComponent(account) + "/tabs" + (tab ? "/" + encodeURIComponent(tab) : "");

const emptyWorkspaces = new WeakMap<ManagedBrowser, {client: string; expires: number}>();

/** One instance per authenticated socket. A challenge grants no input.
 * Only the confirmation returned by the browser can start a writer. */
export class BrowserControl {
  private challenge?: { target: BrowserTarget; generation: number; nonce: string; expires: number; dialog?: string };
  private writer?: { target: BrowserTarget; generation: number; token: string; expires: number };
  private timer?: ReturnType<typeof setTimeout>;
  private readonly client = randomUuid();
  private last = "";

  constructor(private chrome: ManagedBrowser, private clock: Clock, private send: (value: unknown) => void,
    private projectionOwner?: string, private beforeTake?: () => void, private desktop?: DesktopControl) {}

  private source(target: BrowserTarget) {
    return target.tab && this.desktop?.matches(target.account, target.tab) ? this.desktop : this.chrome;
  }

  offer(target: BrowserTarget, generation: number, dialog?: string) {
    const current = this.challenge;
    if (!current || current.generation !== generation || controlPath(current.target) !== controlPath(target)
        || dialog !== current.dialog || current.expires <= this.clock.monotonic()) {
      this.challenge = { target, generation, dialog, nonce: randomUuid(), expires: this.clock.monotonic() + 90 };
      this.arm();
    }
    const owner = target.tab ? this.source(target).controlStatus?.(target.account, target.tab) : "free";
    const message = { type: "control", path: controlPath(target), generation, owner, dialog, challenge: this.challenge!.nonce };
    const snapshot = JSON.stringify(message);
    if (snapshot !== this.last) { this.send(message); this.last = snapshot; }
  }

  private arm() {
    clearTimeout(this.timer);
    const deadline = this.writer?.expires ?? this.challenge?.expires;
    if (!deadline) return;
    this.timer = setTimeout(() => {
      if (this.writer && this.writer.expires <= this.clock.monotonic()) this.pause();
      else if (this.challenge) {
        const { target, generation, dialog } = this.challenge;
        this.challenge = undefined;
        this.offer(target, generation, dialog);
      }
    }, Math.max(1, Math.ceil((deadline - this.clock.monotonic()) * 1000)));
  }

  async take(path: string, generation: number, nonce: unknown, current: () => Promise<boolean>) {
    const offer = this.challenge;
    if (this.writer || !offer || nonce !== offer.nonce || generation !== offer.generation
      || offer.expires <= this.clock.monotonic() || path !== controlPath(offer.target)) return;
    this.challenge = undefined;
    const { account, tab } = offer.target;
    try {
      if (!await current()) return;
      if (!tab) {
        const workspace = emptyWorkspaces.get(this.chrome);
        if (workspace && workspace.expires > this.clock.monotonic()) return;
        emptyWorkspaces.set(this.chrome, {client: this.client, expires: this.clock.monotonic() + 30});
      }
      this.beforeTake?.();
      const source = this.source(offer.target);
      const token = !tab ? randomUuid() : source === this.desktop ? (await source.claim(account, tab, current)).token :
        (await this.chrome.claim(account, tab, { kind: "human", id: this.client }, true, this.projectionOwner, current)).token;
      if (!await current()) {
        if (tab) await source.finishControl(account, tab, token, "pause");
        else this.releaseWorkspace();
        return;
      }
      this.writer = { target: offer.target, generation, token, expires: this.clock.monotonic() + 30 };
      this.arm();
      return { token };
    } finally {
      if (await current()) this.offer(offer.target, generation, offer.dialog);
    }
  }

  private releaseWorkspace() {
    if (emptyWorkspaces.get(this.chrome)?.client === this.client) emptyWorkspaces.delete(this.chrome);
  }

  owns(path: string, generation: number, token: unknown) {
    const writer = this.writer;
    if (!writer || controlPath(writer.target) !== path || writer.generation !== generation || token !== writer.token
        || writer.expires <= this.clock.monotonic()) return false;
    const {account, tab} = writer.target;
    if (tab) this.source(writer.target).checkHumanControl(account, tab, writer.token);
    else if (emptyWorkspaces.get(this.chrome)?.client !== this.client) return false;
    return true;
  }

  async change(action: "heartbeat" | "handback" | "clear", current: () => Promise<boolean>) {
    const writer = this.writer;
    if (!writer) return false;
    const { account, tab } = writer.target;
    if (action === "heartbeat") {
      if (tab && this.desktop?.matches(account,tab)) this.desktop.renew(account,tab,writer.token);
      writer.expires = this.clock.monotonic() + 30;
      if (!tab) emptyWorkspaces.set(this.chrome, {client: this.client, expires: writer.expires});
      this.arm();
      return true;
    }
    if (tab && action === "clear" && this.desktop?.matches(account,tab)) {
      this.pause();
      return true;
    }
    if (tab) await this.source(writer.target).finishControl(account, tab, writer.token, action, current);
    if (action === "handback" && this.writer === writer) {
      if (!tab) this.releaseWorkspace();
      this.writer = undefined;
      this.arm();
    }
    return true;
  }

  pause(renew = true) {
    clearTimeout(this.timer);
    const writer = this.writer;
    this.writer = undefined;
    this.challenge = undefined;
    this.last = "";
    this.releaseWorkspace();
    if (!writer) return;
    const { account, tab } = writer.target;
    this.send({ type: "paused", generation: writer.generation });
    if (tab) void this.source(writer.target).finishControl(account, tab, writer.token, "pause").catch(() => {});
    // A timeout leaves the page visible. Offer an explicit new takeover.
    if (renew) this.offer(writer.target, writer.generation);
  }

  reset() {
    this.pause(false);
  }
}
