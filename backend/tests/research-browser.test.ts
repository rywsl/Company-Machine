import { mkdtempSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import { ResearchBrowserRuntime } from "../src/research-browser";
import { operatorMachines } from "../src/operator-machines";
import { browserPageAction, type BrowserDocumentCheck } from "../src/managed-browser-page";

class FakeBrowser {
  private readonly listeners = new Set<(kind: "status") => void>();
  private url = "";
  closed = false;
  readonly accountRecords: string[] = ["github"];
  readonly roots: string[] = [];
  readonly claims: unknown[] = [];
  readonly openedAccounts: string[] = [];
  scriptValue: unknown;
  loaderId = "document-1";
  onScript?: () => void | Promise<void>;
  scripts = 0;
  status() { return { enabled: true, state: "ready" as const }; }
  setEnabled() { return this.status(); }
  subscribe(listener: (kind: "status") => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  accounts() { return this.accountRecords.map(id => ({ id, name: id })); }
  hasAccount(id: string) { return this.accountRecords.includes(id); }
  createAccount(input: { id: string }) { this.accountRecords.push(input.id); return input; }
  async openTab(account: string, url: string) { this.openedAccounts.push(account); this.url = url; return { id: "tab", url, title: "" }; }
  async claim(_account: string, _tab: string, owner: unknown) { this.claims.push(owner); return { token: "lease" }; }
  release() { return true; }
  async perform(_account: string, _tab: string, _lease: string, action: { type: string; url?: string; selector?: string },
    checkDocument?: BrowserDocumentCheck) {
    if (action.type === "navigate" && action.url) this.url = action.url;
    const frame = { id: "main", url: this.url, loaderId: this.loaderId };
    if (action.type === "script") {
      const chrome = { send: async (method: string) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method !== "Runtime.evaluate") throw Error(method);
        this.scripts++;
        await this.onScript?.();
        return { result: { value: this.scriptValue } };
      } };
      return browserPageAction(chrome as never, "test", action as never, ["*"], 1, false, false, checkDocument);
    }
    await checkDocument?.(frame);
    if (action.type === "cdp") return { url: this.url, title: "", value: this.scriptValue };
    if (action.type === "read") return { url: this.url, title: "动态页", text: "热点原因和因子" };
    return { url: this.url, title: "动态页", elements: [{ tag: "button", label: "加载更多", selector: "#more" }] };
  }
  async closeTab() {}
  async close() { this.closed = true; }
  async visualSource() { throw new Error("not used"); }
}

const publicPage = "https://example.com/thread";
const script = { type: "script", expression: "document.querySelector('article')?.id" };
function anonymousResearch(browser: FakeBrowser) {
  return new ResearchBrowserRuntime({
    root: tmpdir(), browser: browser as never,
    lookup: async host => [{ address: host === "intranet.example.com" ? "127.0.0.1" : "93.184.216.34", family: 4 }],
  });
}

test("anonymous Operator research returns only the current script value without recording page evidence in events", async () => {
  const browser = new FakeBrowser();
  const runtime = anonymousResearch(browser);
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  let active = true;
  const call = operatorMachines(undefined, {} as never, { id: "operator", businessSystemId: "system" } as never,
    { id: "unit-run", runId: "run", attempt: 1 } as never, "owner", () => active,
    (event, data) => events.push({ event, data }), undefined, undefined, runtime)!;
  try {
    const { id } = await call("browser.research.open", { url: publicPage }, "open") as { id: string };
    const step = () => call("browser.research.step", { sessionId: id, action: script }, "script");
    browser.scriptValue = { url: publicPage, id: "reply-23", parentId: "comment-7", text: "private-result", href: publicPage + "#reply-23" };
    expect(await step()).toMatchObject({ id, url: publicPage, title: "动态页", text: "热点原因和因子", value: browser.scriptValue });
    expect(await call("browser.research.observe", { sessionId: id }, "observe")).not.toHaveProperty("value");
    for (const value of [false, 0, "", null]) {
      browser.scriptValue = value;
      expect(await step()).toHaveProperty("value", value);
    }
    browser.scriptValue = undefined;
    expect(await step()).not.toHaveProperty("value");
    browser.scriptValue = "lost-claim";
    browser.onScript = () => { active = false; };
    await expect(step()).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_ENDED");
    expect(events.find(item => item.event === "operator.browser.action.finished" && item.data.tool === "browser.research.step"))
      .toMatchObject({ data: { status: "completed" } });
    for (const secret of ["private-result", "reply-23", "lost-claim", script.expression, publicPage, "热点原因"]) {
      expect(JSON.stringify(events)).not.toContain(secret);
    }
  } finally { await runtime.closeAll(); }
});

test("research keeps named accounts, other owners, subframes and non-script actions snapshot-only", async () => {
  const browser = new FakeBrowser();
  const runtime = anonymousResearch(browser);
  const owner = "operator:current";
  browser.scriptValue = "never-forward";
  try {
    const { id } = await runtime.open(owner, publicPage);
    await expect(runtime.step("operator:other", id, script)).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    expect(browser.scripts).toBe(0);
    for (const action of [{ type: "cdp", method: "DOM.getDocument" }, { type: "read", selector: "body" },
      { type: "snapshot" }, { ...script, frameId: "child" }]) {
      expect(await runtime.step(owner, id, action)).not.toHaveProperty("value");
    }
    await expect(runtime.step(owner, id, { type: "cdp", method: "Browser.getVersion" })).rejects.toHaveProperty("code", "BROWSER_INPUT_INVALID");
    for (const account of ["github", "research-anonymous"]) {
      const named = await runtime.open(owner, publicPage, account);
      expect(await runtime.step(owner, named.id, script)).not.toHaveProperty("value");
    }
    const foreman = await runtime.open("foreman:turn", publicPage);
    expect(await runtime.step("foreman:turn", foreman.id, script)).not.toHaveProperty("value");
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
  } finally { await runtime.closeAll(); }
});

test("anonymous research script values enforce byte limits, public pages and live ownership", async () => {
  const browser = new FakeBrowser();
  const runtime = anonymousResearch(browser);
  const owner = "operator:current";
  const { id } = await runtime.open(owner, publicPage);
  try {
    await expect(runtime.step(owner, id, { ...script, maxBytes: 4 * 1024 * 1024 + 1 })).rejects.toHaveProperty("code", "BROWSER_INPUT_INVALID");
    expect(browser.scripts).toBe(0);
    browser.scriptValue = "文".repeat(350);
    await expect(runtime.step(owner, id, { ...script, maxBytes: 1024 })).rejects.toHaveProperty("code", "BROWSER_RESULT_TOO_LARGE");
    browser.scriptValue = "a".repeat(512 * 1024);
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "BROWSER_RESULT_TOO_LARGE");
    browser.scriptValue = "unavailable";
    const internal = "https://intranet.example.com/";
    await expect(runtime.step(owner, id, { type: "navigate", url: internal })).rejects.toHaveProperty("code", "RESEARCH_PRIVATE_ADDRESS");
    browser.onScript = async () => { await browser.openTab("research-anonymous", internal); };
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "RESEARCH_PRIVATE_ADDRESS");
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "RESEARCH_PRIVATE_ADDRESS");
    expect(browser.scripts).toBe(3);
    await browser.openTab("research-anonymous", publicPage);
    browser.onScript = async () => { await browser.openTab("research-anonymous", publicPage + "?next=1"); };
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "BROWSER_DOCUMENT_CHANGED");
    browser.onScript = () => { browser.loaderId = "document-2"; };
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "BROWSER_DOCUMENT_CHANGED");
    browser.onScript = async () => { await runtime.close(owner, id); };
    await expect(runtime.step(owner, id, script)).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
  } finally { await runtime.closeAll(); }
});

test("research browser reuses the workbench browser and selected account", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-research-browser-test-"));
  const browser = new FakeBrowser();
  const runtime = new ResearchBrowserRuntime({
    root,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    browser: browser as never,
  });
  const first = await runtime.open("foreman:turn-1", "https://example.com/news", "github");
  const second = await runtime.open("operator:run-1", "https://example.com/video", "github");
  expect(first.id).not.toBe(second.id);
  expect(first.accountId).toBe("github");
  expect(second.accountId).toBe("github");
  expect(browser.openedAccounts).toEqual(["github", "github"]);
  expect((browser.claims[0] as { origins?: string[] }).origins?.includes("*")).toBe(true);
  expect((await runtime.step("foreman:turn-1", first.id, { type: "navigate", url: "https://example.com/video" })).url).toBe("https://example.com/video");
  expect((await runtime.observe("operator:run-1", second.id)).text).toContain("热点原因");
  await runtime.closeAll();
  expect(browser.closed).toBe(false);
});

test("research browser factory fallback still cleans up its private profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-research-browser-test-"));
  const browsers: FakeBrowser[] = [];
  const runtime = new ResearchBrowserRuntime({
    root,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    browserFactory: (profileRoot) => {
      const browser = new FakeBrowser();
      browser.roots.push(profileRoot);
      browsers.push(browser);
      return browser as never;
    },
  });
  const session = await runtime.open("operator:run-1", "https://example.com/video");
  await runtime.close("operator:run-1", session.id);
  expect(browsers).toHaveLength(1);
  expect(browsers[0].closed).toBe(true);
  expect(existsSync(browsers[0].roots[0])).toBe(false);
});

test("research browser opens an anonymous profile when no account is selected", async () => {
  const browser = new FakeBrowser();
  browser.accountRecords.push("writer");
  const runtime = new ResearchBrowserRuntime({
    root: mkdtempSync(join(tmpdir(), "mao-research-browser-test-")),
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    browser: browser as never,
  });
  const session = await runtime.open("foreman:turn-3", "https://example.com/", undefined);
  expect(session.accountId).toBe("research-anonymous");
  expect(browser.openedAccounts).toEqual(["research-anonymous"]);
  await runtime.closeAll();
});

test("research browser rejects private DNS results", async () => {
  const runtime = new ResearchBrowserRuntime({
    root: mkdtempSync(join(tmpdir(), "mao-research-browser-test-")),
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    browserFactory: () => new FakeBrowser() as never,
  });
  await expect(runtime.open("foreman:turn-2", "https://internal.example/"))
    .rejects.toHaveProperty("code", "RESEARCH_PRIVATE_ADDRESS");
});
