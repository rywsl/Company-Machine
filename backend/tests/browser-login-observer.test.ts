// @external-acceptance-file
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserLoginObserver } from "../src/browser-login-observer";
import { ChromeSession, pause } from "../src/chrome-session";
import { SystemClock } from "../src/legacy/foundation";

const condition = { origin: "https://example.invalid", selector: "#account", text: "Account one", exactText: true };
type Call = { method: string; params: Record<string, any>; session?: string };
type Listener = (method: string, params: Record<string, any>, session?: string) => void;

function fixture() {
  const calls: Call[] = [], listeners = new Set<Listener>();
  let loaderId = "first", context = 0, notifications = 0;
  let intercept: ((call: Call) => any) | undefined;
  const chrome = {
    async send(method: string, params: Record<string, any> = {}, session?: string): Promise<any> {
      const call = { method, params, session };
      calls.push(call);
      const overridden = await intercept?.(call);
      if (overridden !== undefined) return overridden;
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", loaderId } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: ++context };
      return {};
    },
    onEvent(listener: Listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const emit = (method: string, params: Record<string, any> = {}, session = "login") => {
    for (const listener of listeners) listener(method, params, session);
  };
  const observer = new BrowserLoginObserver(chrome, "login", condition, () => { notifications++; });
  const navigate = (next: string) => { loaderId = next; emit("Page.frameNavigated", { frame: { id: "main", loaderId } }); };
  return { chrome, observer, calls, listeners, emit, navigate, get notifications() { return notifications; },
    intercept(work?: typeof intercept) { intercept = work; } };
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await check()) return;
    await pause(10);
  }
  expect(await check()).toBe(true);
}

test("login observer scopes bindings to explicit isolated contexts without enabling Runtime", async () => {
  const f = fixture();
  f.observer.retain();
  try {
    await f.observer.start();
    const binding = f.calls.find(call => call.method === "Runtime.addBinding")!;
    expect(binding).toMatchObject({ session: "login", params: { executionContextId: 1 } });
    expect(binding.params.executionContextName).toBeUndefined();
    expect(f.calls.map(call => call.method)).toEqual([
      "Page.enable", "Page.getFrameTree", "Page.createIsolatedWorld", "Runtime.addBinding", "Runtime.evaluate", "Page.getFrameTree",
    ]);
    const event = { name: binding.params.name, executionContextId: 1, payload: "matched" };
    f.emit("Runtime.bindingCalled", event, "unrelated");
    f.emit("Runtime.bindingCalled", { ...event, executionContextId: 2 });
    f.emit("Runtime.bindingCalled", { ...event, name: "unrelated" });
    f.emit("Runtime.bindingCalled", { ...event, payload: "invalid" });
    expect(f.notifications).toBe(0);
    f.emit("Runtime.bindingCalled", event);
    expect(f.notifications).toBe(1);
    f.emit("Page.frameNavigated", { frame: { id: "child", parentId: "main" } });
    f.emit("Page.navigatedWithinDocument", { frameId: "main" });
    await pause(10);
    expect(f.calls.filter(call => call.method === "Runtime.addBinding")).toHaveLength(1);
  } finally { await f.observer.close(); }
  expect(f.listeners.size).toBe(0);
});

test("login observer reinstalls after navigation and recovers a context destroyed during installation", async () => {
  const f = fixture();
  try {
    await f.observer.start();
    let raced = false;
    f.intercept(call => {
      if (!raced && call.method === "Runtime.evaluate" && call.params.returnByValue) {
        raced = true;
        f.navigate("redirected");
        throw Error("Execution context was destroyed");
      }
    });
    f.navigate("redirect");
    await until(() => f.calls.filter(call => call.method === "Runtime.addBinding").length === 3);
    const bindings = f.calls.filter(call => call.method === "Runtime.addBinding");
    expect(bindings.map(call => call.params.executionContextId)).toEqual([1, 2, 3]);
    const binding = bindings[2].params;
    f.emit("Runtime.bindingCalled", { name: binding.name, executionContextId: 1, payload: "matched" });
    expect(f.notifications).toBe(0);
    f.emit("Runtime.bindingCalled", { name: binding.name, executionContextId: 3, payload: "matched" });
    expect(f.notifications).toBe(1);
    expect(f.calls.some(call => call.method === "Runtime.enable")).toBe(false);
  } finally { await f.observer.close(); }
});

test("login observer releases every owner and stops retries and pending installation on cancellation", async () => {
  const f = fixture(), first = new AbortController(), second = new AbortController();
  f.observer.retain(first.signal);
  f.observer.retain(first.signal);
  f.observer.retain(second.signal);
  await f.observer.start();
  first.abort();
  expect(f.observer.active).toBe(true);
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  f.intercept(call => call.method === "Page.createIsolatedWorld" ? pending : undefined);
  f.navigate("next");
  await until(() => f.calls.filter(call => call.method === "Page.createIsolatedWorld").length === 2);
  second.abort();
  expect(f.observer.active).toBe(false);
  resume();
  await f.observer.close();
  expect(f.listeners.size).toBe(0);
  expect(f.calls.filter(call => call.method === "Runtime.addBinding")).toHaveLength(1);
  expect(f.calls.at(-1)?.method).toBe("Runtime.removeBinding");
  const count = f.calls.length;
  f.navigate("closed");
  await pause(300);
  expect(f.calls).toHaveLength(count);

  const retry = fixture();
  await retry.observer.start();
  retry.intercept(call => { if (call.method === "Page.getFrameTree") throw Error("Navigating"); });
  retry.navigate("retry");
  await until(() => retry.calls.filter(call => call.method === "Page.getFrameTree").length === 3);
  await retry.observer.close();
  const closedCount = retry.calls.length;
  await pause(300);
  expect(retry.calls).toHaveLength(closedCount);
});

test("login observer retries transient navigation failures and closes when its CDP session detaches", async () => {
  const f = fixture();
  try {
    await f.observer.start();
    let failed = false;
    f.intercept(call => {
      if (!failed && call.method === "Page.getFrameTree") { failed = true; throw Error("Navigating"); }
    });
    f.navigate("new");
    await until(() => f.calls.filter(call => call.method === "Runtime.addBinding").length === 2);
    f.emit("Target.detachedFromTarget", { sessionId: "other" }, "");
    expect(f.observer.active).toBe(true);
    f.emit("Target.detachedFromTarget", { sessionId: "login" }, "");
    expect(f.observer.active).toBe(false);
  } finally { await f.observer.close(); }
  expect(f.listeners.size).toBe(0);
});

test("login observer reports installation errors and removes partially installed bindings", async () => {
  const f = fixture();
  f.intercept(call => call.method === "Runtime.evaluate" && call.params.returnByValue
    ? { exceptionDetails: { text: "Invalid selector" } } : undefined);
  await expect(f.observer.start()).rejects.toMatchObject({ code: "BROWSER_OBSERVATION_FAILED" });
  await f.observer.close();
  expect(f.listeners.size).toBe(0);
  expect(f.calls.at(-1)?.method).toBe("Runtime.removeBinding");
});

const executable = process.env.MAO_ACCEPTANCE_CHROME ?? process.env.MAO_TEST_CHROME;
if (executable && existsSync(executable)) {
  test("real Chrome login bindings survive redirects and reloads with Runtime events disabled", { timeout: 35_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-login-observer-"));
    const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/redirect") return Response.redirect(new URL("/after", request.url), 302);
      return new Response(`<p id="account">Account two</p><script>
        window.beforeObserverKeys = Object.getOwnPropertyNames(globalThis);
        window.setAccount = text => document.querySelector('#account').textContent = text;
        ${path === "/after" ? "setTimeout(() => setAccount('Account one'), 350)" : ""}
      </script>`, { headers: { "content-type": "text/html" } });
    } });
    let chrome: ChromeSession | undefined, observer: BrowserLoginObserver | undefined;
    const calls: string[] = [];
    try {
      chrome = await ChromeSession.start(executable, root, new SystemClock(), { native: false });
      const { targetId } = await chrome.send("Target.createTarget", { url: site.url.origin });
      const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
      let runtimeEvents = 0;
      chrome.onEvent((method, _, session) => {
        if (session === sessionId && ["Runtime.executionContextCreated", "Runtime.consoleAPICalled"].includes(method)) runtimeEvents++;
      });
      const transport = { onEvent: chrome.onEvent.bind(chrome), send: async (...args: Parameters<ChromeSession["send"]>) => {
        calls.push(args[0]);
        return chrome!.send(...args);
      } };
      const evaluate = async (expression: string) => (await chrome!.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
      await until(() => evaluate("document.readyState === 'complete'"));
      let changes = 0;
      observer = new BrowserLoginObserver(transport, sessionId, { ...condition, origin: site.url.origin }, () => { changes++; });
      await observer.start();
      await until(() => changes >= 1);
      await evaluate("console.debug('login observer regression')");
      expect(await evaluate("Object.getOwnPropertyNames(globalThis).filter(key => !beforeObserverKeys.includes(key) && key !== 'setAccount' && key !== 'beforeObserverKeys')")).toEqual([]);
      let previous = changes;
      await evaluate("setAccount('Account one')");
      await until(() => changes > previous);
      previous = changes;
      await evaluate("setAccount('Account two')");
      await until(() => changes > previous);
      previous = changes;
      await chrome.send("Page.navigate", { url: site.url.origin + "/redirect" }, sessionId);
      await until(() => changes >= previous + 2);
      expect(await evaluate("document.querySelector('#account').textContent")).toBe("Account one");
      previous = changes;
      await chrome.send("Page.reload", {}, sessionId);
      await until(() => changes >= previous + 2);
      expect(await evaluate("document.querySelector('#account').textContent")).toBe("Account one");
      expect(calls).not.toContain("Runtime.enable");
      expect(calls).not.toContain("Page.addScriptToEvaluateOnNewDocument");
      expect(runtimeEvents).toBe(0);
      await observer.close();
      previous = changes;
      await evaluate("setAccount('Account two')");
      await pause(100);
      expect(changes).toBe(previous);
      await chrome.send("Page.reload", {}, sessionId);
      await pause(650);
      expect(changes).toBe(previous);
    } finally {
      await observer?.close();
      await chrome?.close();
      site.stop(true);
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
