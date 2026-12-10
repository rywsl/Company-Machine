import { mkdtempSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import { ResearchBrowserRuntime } from "../src/research-browser";

class FakeBrowser {
  private readonly listeners = new Set<(kind: "status") => void>();
  private url = "";
  closed = false;
  readonly accountRecords: string[] = ["github"];
  readonly roots: string[] = [];
  readonly claims: unknown[] = [];
  readonly openedAccounts: string[] = [];
  status() { return { enabled: true, state: "ready" as const }; }
  setEnabled() { return this.status(); }
  subscribe(listener: (kind: "status") => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  accounts() { return this.accountRecords.map(id => ({ id, name: id })); }
  hasAccount(id: string) { return this.accountRecords.includes(id); }
  createAccount(input: { id: string }) { this.accountRecords.push(input.id); return input; }
  async openTab(account: string, url: string) { this.openedAccounts.push(account); this.url = url; return { id: "tab", url, title: "" }; }
  async claim(_account: string, _tab: string, owner: unknown) { this.claims.push(owner); return { token: "lease" }; }
  release() { return true; }
  async perform(_account: string, _tab: string, _lease: string, action: { type: string; url?: string; selector?: string }) {
    if (action.type === "navigate" && action.url) this.url = action.url;
    if (action.type === "read") return { url: this.url, title: "动态页", text: "热点原因和因子" };
    return { url: this.url, title: "动态页", elements: [{ tag: "button", label: "加载更多", selector: "#more" }] };
  }
  async closeTab() {}
  async close() { this.closed = true; }
  async visualSource() { throw new Error("not used"); }
}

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
