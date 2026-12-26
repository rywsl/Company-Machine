// @external-acceptance-file
import { request as mailboxRequest } from "../src/legacy/factoryctl";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { openOperatorMailbox, writePlatformContract } from "../src/platform-contract";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserMachineRuntime, parseBrowserMachinePublication } from "../src/browser-machine";
import { openAsyncBusinessStore } from "../src/async-db";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { SqliteStore } from "../src/db";
import { FactoryError } from "../src/legacy/errors";
import { FakeClock } from "../src/legacy/foundation";
import { ManagedBrowser, type BrowserTab } from "../src/managed-browser";
import { AttemptBrowserVision } from "../src/browser-vision";
import type { CaptchaScan } from "../src/browser-captcha";
import type { BusinessUnit } from "../src/models";
import { operatorMachines } from "../src/operator-machines";
import { createAsyncStorageProviders, closeAsyncStorage } from "../src/storage-factory";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const captcha = (overrides: Partial<CaptchaScan> = {}): CaptchaScan => ({
  found: true, kind: "point-select", label: "点选验证码", instruction: "请点击图中的目标",
  hint: "", box: { x: 10, y: 20, width: 300, height: 200 }, selector: ".captcha-img",
  itemBox: { x: 12, y: 22, width: 280, height: 180 }, commitBox: { x: 240, y: 210, width: 80, height: 36 },
  viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 }, canvas: false, recommended: "point-select",
  ...overrides,
});


function machineFixture(entryUrl: string) {
  const time = new Date().toISOString();
  return {
    id: "browser-example", name: "Browser example", kind: "machine", status: "ready",
    projectId: "project", businessSystemId: "system", machineRef: "browser://machine/browser-example",
    createdAt: time, updatedAt: time, metadata: { browserMachine: { accountId: "profile", entryUrl, access: "system" } },
  } satisfies BusinessUnit;
}

function pageFixture() {
  const tabs = new Map<string, BrowserTab>();
  const receipts = new Set<string>();
  const listeners = new Set<Parameters<ManagedBrowser["subscribe"]>[0]>();
  let clicks = 0;
  let navigations = 0;
  let waitAfterClick = false;
  let captchaScan: CaptchaScan | undefined;
  let captchaAfterClick = false;
  let captchaOnSelectorFailure = false;
  let preDispatch: CaptchaScan | undefined;
  const captchaActions: string[] = [];
  const empty = () => captcha({ found: false, kind: "", label: "", instruction: "", box: null, itemBox: null, commitBox: null, recommended: "" });
  const source = {
    check: async () => undefined,
    capture: async () => png,
    captureWithCaptcha: async () => ({
      bytes: png, cssWidth: 280, cssHeight: 180, originX: 12, originY: 22, scrollY: 0,
      region: "captcha" as const, captcha: captchaScan ?? empty(),
    }),
    subscribe: async () => undefined,
    onAccessChange: () => () => undefined,
  };
  const browser: ConstructorParameters<typeof BrowserMachineRuntime>[1] = {
    hasAccount: (id) => id === "profile",
    openTab: async (_, url = "about:blank", id = "", existingOnly = false) => {
      const previous = tabs.get(id);
      if (previous) return previous;
      if (existingOnly) throw new FactoryError("BROWSER_TAB_MISSING", "Fixture tab was closed");
      const tab = { id, url, title: "Fixture" };
      tabs.set(id, tab);
      return tab;
    },
    tabs: async () => [...tabs.values()],
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    watchLogin: async () => {},
    incarnation: async (_, id) => id,
    claim: async (_, __, owner) => ({ token: "fixture-token", owner, expiresAt: Date.now() + 60_000 }),
    release: () => true,
    visualSource: async () => source,
    observe: async (_, id, condition) => ({ ...tabs.get(id)!, matches: condition?.selector === "#receipt" ? receipts.has(id) : true }),
    perform: async (_, id, __, action) => {
      const tab = tabs.get(id)!;
      if (action.type === "navigate") {
        navigations++;
        tab.url = action.url;
      }
      if (action.type === "waitFor" && action.selector === "#old-submit") {
        if (captchaOnSelectorFailure) captchaScan = captcha({ kind: "geetest", label: "极验验证", instruction: "" });
        throw new FactoryError("BROWSER_ELEMENT_NOT_FOUND", "Fixture selector changed");
      }
      if (action.type === "captcha") return { url: tab.url, title: tab.title, captcha: captchaScan ?? empty() };
      if (["clickAt", "drag", "captchaCommit", "captchaFill", "captchaOpen"].includes(action.type)) {
        captchaActions.push(action.type);
        return { url: tab.url, title: tab.title, captcha: captchaScan ?? empty() };
      }
      if (action.type === "click") {
        if (preDispatch) {
          const failure = preDispatch;
          preDispatch = undefined;
          throw new FactoryError("BROWSER_HUMAN_VERIFICATION_REQUIRED", "Fixture challenge", { captcha: failure, preDispatch: true });
        }
        clicks++;
        if (captchaAfterClick) {
          captchaAfterClick = false;
          captchaScan = captcha({ kind: "geetest", label: "极验验证", instruction: "" });
        } else if (!waitAfterClick) receipts.add(id);
      }
      return { url: tab.url, title: tab.title };
    },
  };
  return {
    browser, tabs, clicks: () => clicks, navigations: () => navigations,
    captchaActions: () => [...captchaActions],
    setCaptcha: (value: CaptchaScan | undefined) => { captchaScan = value; },
    captcha: () => captchaScan,
    hideReceipt: () => { waitAfterClick = true; },
    captchaAfterNextClick: () => { captchaAfterClick = true; },
    captchaOnSelectorFailure: () => { captchaOnSelectorFailure = true; },
    preDispatchCaptcha: (value: CaptchaScan) => { preDispatch = value; },
    revealReceipt: (id: string) => {
      receipts.add(id);
      for (const listener of listeners) listener("document");
    },
  };
}

const origin = "https://app.example.com";
const receipt = { origin, selector: "#receipt" };
const base = { projectId: "project", accountId: "profile", entryUrl: origin, name: "Shipment website" };
const context = (machine: BusinessUnit, requestId: string) => ({
  machine, requestId, caller: { unitId: "caller", unitRunId: "attempt", runId: "run", businessSystemId: "system" }, active: async () => true,
});

test("paused Machine batches validate the entire plan and retain uncertain receipts on failure", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    const ctx = context(machineFixture(origin), "batch");
    const runtime = new BrowserMachineRuntime(store.db, page.browser, new FakeClock());
    const input = { value: "test" };
    const batch = (actions: unknown[], payload = input) => runtime.invoke("machine.browser.batch", { actions, input: payload }, ctx);
    expect(await runtime.invoke("machine.call", { input }, ctx)).toMatchObject({ status: "needs_agent" });
    const click = { type: "click", selector: "#start", receipt };
    await expect(batch([click], { value: "different" })).rejects.toHaveProperty("code", "BROWSER_MACHINE_CALL_CONFLICT");
    await expect(batch([click, { type: "navigate", url: "https://other.example/" }])).rejects.toHaveProperty("code", "BROWSER_MACHINE_INVALID");
    await expect(batch([click, { type: "fill", selector: "#name", input: "unknown" }])).rejects.toHaveProperty("code", "BROWSER_MACHINE_INPUT_REQUIRED");
    await expect(batch([click, { type: "script", expression: "" }])).rejects.toHaveProperty("code", "BROWSER_INPUT_INVALID");
    expect(page.clicks()).toBe(0);
    expect(await batch([{ type: "snapshot" }, { type: "fill", selector: "#name", input: "value" }, { type: "waitFor", selector: "#done" }]))
      .toMatchObject({ checkpoint: 2, batch: { durationsMs: [0, 0, 0] } });
    page.hideReceipt();
    await expect(batch([click, click])).rejects.toHaveProperty("code", "BROWSER_MACHINE_RECEIPT_MISSING");
    await expect(batch([click])).rejects.toHaveProperty("code", "BROWSER_MACHINE_RECEIPT_REQUIRED");
    expect(await runtime.invoke("machine.browser.observe", { input }, ctx)).toMatchObject({ checkpoint: 2, uncertainStep: true });
    expect(page.clicks()).toBe(1);
  } finally { store.close(); }
});

function interactiveFixture() {
  const evidence=new Set<string>();
  const db={query(sql:string) {
    if(sql.startsWith("SELECT attempt FROM unit_runs")) return {get:(unit:string,run:string,caller:string)=>{
      expect([unit,run,caller]).toEqual(["attempt","run","caller"]);
      return {attempt:1};
    }};
    if(sql.includes("unit_recovery_calls"))return {run:(unit:string,attempt:number,id:string,kind:string)=>{
      expect([unit,attempt,kind]).toEqual(["attempt",1,"interactive"]);
      evidence.add(id);
      return {changes:1};
    }};
    return {get:()=>({tab_id:"tab",config:JSON.stringify({accountId:"profile",match:{origin}}),manually_confirmed:0})};
  }};
  return {db:db as never,evidence};
}

test("authorized session fill accepts literal text and value without mixing in Machine input bindings", async () => {
  const page = pageFixture();
  await page.browser.openTab("profile", origin, "tab");
  const actions: unknown[] = [];
  const { perform } = page.browser;
  page.browser.perform = async (account, tab, token, action) => {
    actions.push(action);
    return perform(account, tab, token, action);
  };
  const {db,evidence}=interactiveFixture();
  const runtime = new BrowserMachineRuntime(db, page.browser, new FakeClock());
  const invoke = (args: Record<string, unknown>, active = true) => runtime.operatorSession(
    args.actions ? "browser.session.batch" : "browser.session.step", { sessionId: "allowed", ...args },
    context(machineFixture(origin), "fill").caller, async () => active);
  const fill = { type: "fill", selector: "#search" };
  const text = "上海火锅";
  await invoke({ action: { ...fill, value: text } });
  await invoke({ actions: [{ ...fill, text: "" }, { ...fill, value: text }] });
  expect(actions).toEqual([{ ...fill, text }, { ...fill, text: "" }, { ...fill, text }]);
  for (const fields of [{ text, value: "different" }, { input: "term" }, { input: "term", value: text },
    { value: 1 }, { value: "a".repeat(8193) }, { selector: "", text }]) {
    await expect(invoke({ actions: [{ type: "click", selector: "#go" }, { ...fill, ...fields }] }))
      .rejects.toMatchObject({ code: "BROWSER_MACHINE_INVALID", message: expect.stringContaining("selector") });
  }
  await expect(invoke({ action: { ...fill, value: text } }, false)).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
  expect(actions).toHaveLength(3);
  expect(evidence.size).toBe(1);
});

test("session batches share one lease and stop at revocation, timeout or oversized output", async () => {
  const clock = new FakeClock();
  const page = pageFixture();
  await page.browser.openTab("profile", origin, "tab");
  let active = true;
  let released = 0;
  let claimed = 0;
  let performed = 0;
  const {db,evidence}=interactiveFixture();
  const runtime = new BrowserMachineRuntime(db, page.browser, clock);
  const { claim, perform } = page.browser;
  page.browser.claim = async (...args) => { claimed++; return claim(...args); };
  page.browser.release = () => { released++; return true; };
  page.browser.perform = async (account, tab, token, action) => {
    performed++;
    clock.advance(0.125);
    if (action.type === "waitFor") clock.advance(10);
    if (action.type === "read") active = false;
    if (action.type === "script") return { url: origin, title: "", value: "a".repeat(400 * 1024) };
    return perform(account, tab, token, action);
  };
  const batch = (actions: unknown[]) => runtime.operatorSession("browser.session.batch", { sessionId: "allowed", actions },
    context(machineFixture(origin), "batch").caller, async () => active);
  const click = { type: "click", selector: "#submit" };
  const evaluate = { type: "script", expression: "document.title" };
  await expect(batch([])).rejects.toHaveProperty("code", "BROWSER_MACHINE_INVALID");
  expect(evidence.size).toBe(0);
  await expect(batch(Array(17).fill(click))).rejects.toHaveProperty("code", "BROWSER_MACHINE_INVALID");
  await expect(batch([click, { type: "navigate", url: "https://other.example/" }])).rejects.toHaveProperty("code", "BROWSER_MACHINE_INVALID");
  expect(claimed).toBe(0);
  expect(await batch([{ type: "snapshot" }, { type: "waitFor", selector: "#ok" }]))
    .toMatchObject({ batch: { durationsMs: [125, 10125], durationMs: 10250 } });
  expect([claimed, released]).toEqual([1, 1]);
  await expect(batch([evaluate, evaluate, click])).rejects.toHaveProperty("code", "BROWSER_RESULT_TOO_LARGE");
  await expect(batch([...Array(3).fill({ type: "waitFor", selector: "#ok" }), click])).rejects.toHaveProperty("code", "BROWSER_BATCH_TIMEOUT");
  await expect(batch([{ type: "read", selector: "#first" }, click])).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
  expect([performed, claimed, released, page.clicks()]).toEqual([8, 4, 4, 0]);
  expect(evidence.size).toBe(1);
});

test("hands over a page change, verifies the agent's actual steps, promotes the recipe, and replays success without clicking again", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    const old = parseBrowserMachinePublication({ ...base, recipe: { steps: [{ type: "click", selector: "#old-submit", receipt }], verify: receipt } });
    const previous = await runtime.initRecipe(machine.id, old!.recipe);
    const first = context(machine, "one");
    const handoff = await runtime.invoke("machine.call", {}, first);
    expect(handoff).toMatchObject({ status: "needs_agent", checkpoint: 0, uncertainStep: false });
    if (handoff.status !== "needs_agent") throw new Error("Expected a page handoff");
    expect(page.clicks()).toBe(0);
    const repaired = new BrowserMachineRuntime(store.db, page.browser);
    expect(await repaired.invoke("machine.browser.observe", {}, first)).toMatchObject({ status: "needs_agent", tabId: handoff.tabId });
    await repaired.invoke("machine.browser.step", { step: { type: "click", selector: "#new-submit", receipt } }, first);
    const result = await repaired.invoke("machine.browser.repair", { verify: receipt }, first);
    expect(result).toMatchObject({ status: "completed", promoted: true, output: { verified: true, tabId: handoff.tabId } });
    if (result.status !== "completed") throw new Error("Expected a verified receipt");
    expect(await repaired.invoke("machine.call", {}, first)).toMatchObject({ status: "completed", output: result.output });
    expect(page.clicks()).toBe(1);
    expect(await repaired.invoke("machine.call", {}, context(machine, "two"))).toMatchObject({ status: "completed", output: { recipeId: result.output?.recipeId } });
    expect(page.clicks()).toBe(2);
    expect(await runtime.rollback(machine.id)).toBe(previous);
    expect(await repaired.invoke("machine.call", {}, first)).toMatchObject({ status: "completed", output: result.output });
    expect(await repaired.invoke("machine.call", {}, context(machine, "three"))).toMatchObject({ status: "needs_agent" });
    expect(page.clicks()).toBe(2);
  } finally {
    store.close();
  }
});

test("does not repeat an external action when it needs a business receipt", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    const publication = parseBrowserMachinePublication({ ...base, recipe: { steps: [{ type: "click", selector: "#submit", receipt }], verify: receipt } });
    await runtime.initRecipe(machine.id, publication?.recipe);
    const request = context(machine, "receipt-required");
    page.hideReceipt();
    const result = await runtime.invoke("machine.call", {}, request);
    expect(result).toMatchObject({ status: "needs_agent", uncertainStep: true });
    if (result.status !== "needs_agent") throw new Error("Expected an uncertain operation");
    expect(await runtime.invoke("machine.call", {}, request)).toEqual(result);
    await expect(runtime.invoke("machine.browser.step", { step: { type: "click", selector: "#submit", receipt } }, request)).rejects.toHaveProperty("code", "BROWSER_MACHINE_RECEIPT_REQUIRED");
    page.revealReceipt(result.tabId!);
    expect(await runtime.invoke("machine.browser.repair", { verify: receipt }, request)).toMatchObject({ status: "completed" });
    expect(page.clicks()).toBe(1);
  } finally {
    store.close();
  }
});

test("pauses before the first step, lets the agent solve the captcha, and resumes on the original page", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    page.setCaptcha(captcha());
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, recipe: { steps: [{ type: "click", selector: "#submit", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-first");
    const paused = await runtime.invoke("machine.call", {}, request);
    expect(paused).toMatchObject({
      status: "needs_agent", reason: "captcha", checkpoint: 0, uncertainStep: false,
      captcha: { found: true, kind: "point-select" },
    });
    expect(page.clicks()).toBe(0);
    expect(page.navigations()).toBe(1);
    const rowBefore = store.db.query<{ revision: number; state: string }>("SELECT revision,state FROM browser_machine_calls").get()!;
    const scan = await runtime.invoke("machine.browser.captcha", { action: { type: "scan" } }, request);
    expect(scan).toMatchObject({ status: "needs_agent", reason: "captcha", captcha: { found: true, kind: "point-select" } });
    const rowAfterScan = store.db.query<{ revision: number; state: string }>("SELECT revision,state FROM browser_machine_calls").get()!;
    expect(rowAfterScan).toEqual(rowBefore);
    const click = await runtime.invoke("machine.browser.captcha", { action: { type: "clickAt", x: 20, y: 30 } }, request);
    expect(click).toMatchObject({ status: "needs_agent", reason: "captcha" });
    expect(page.captchaActions()).toEqual(["clickAt"]);
    const rowAfterClick = store.db.query<{ revision: number; state: string }>("SELECT revision,state FROM browser_machine_calls").get()!;
    expect(rowAfterClick).toEqual(rowBefore);
    page.setCaptcha(undefined);
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "completed" });
    expect(page.clicks()).toBe(1);
    expect(page.navigations()).toBe(1);
    const final = JSON.parse(store.db.query<{ state: string }>("SELECT state FROM browser_machine_calls").get()!.state);
    expect(final.steps).toEqual([{ type: "click", selector: "#submit", receipt }]);
  } finally {
    store.close();
  }
});

test("only a pre-dispatch CAPTCHA refusal clears the pending action", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    page.preDispatchCaptcha(captcha());
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, recipe: { steps: [{ type: "click", selector: "#submit", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-pre-dispatch");
    const paused = await runtime.invoke("machine.call", {}, request);
    expect(paused).toMatchObject({ status: "needs_agent", reason: "captcha", uncertainStep: false });
    expect(page.clicks()).toBe(0);
    const state = JSON.parse(store.db.query<{ state: string }>("SELECT state FROM browser_machine_calls").get()!.state);
    expect(state.pending).toBeUndefined();
    page.setCaptcha(undefined);
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "completed" });
    expect(page.clicks()).toBe(1);
  } finally {
    store.close();
  }
});

test("keeps an already dispatched action uncertain across a captcha pause and resumes after the receipt", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    page.captchaAfterNextClick();
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, recipe: { steps: [{ type: "click", selector: "#submit", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-post-dispatch");
    const paused = await runtime.invoke("machine.call", {}, request);
    expect(paused).toMatchObject({ status: "needs_agent", reason: "captcha", uncertainStep: true });
    expect(page.clicks()).toBe(1);
    const state = JSON.parse(store.db.query<{ state: string }>("SELECT state FROM browser_machine_calls").get()!.state);
    expect(state.pending).toMatchObject({ type: "click", selector: "#submit" });
    const tabId = (paused as { tabId: string }).tabId;
    await runtime.invoke("machine.browser.captcha", { action: { type: "scan" } }, request);
    await runtime.invoke("machine.browser.captcha", { action: { type: "commit" } }, request);
    page.setCaptcha(undefined);
    page.revealReceipt(tabId);
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "completed" });
    expect(page.clicks()).toBe(1);
  } finally {
    store.close();
  }
});

test("the screenshot path preserves the original pause reason and never mutates the call", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  const root = mkdtempSync(join(tmpdir(), "mao-captcha-observe-"));
  const vision = new AttemptBrowserVision(root);
  try {
    const page = pageFixture();
    page.captchaOnSelectorFailure();
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, recipe: { steps: [{ type: "click", selector: "#old-submit", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-reason");
    const paused = await runtime.invoke("machine.call", {}, request);
    expect(paused).toMatchObject({ status: "needs_agent", reason: "BROWSER_ELEMENT_NOT_FOUND" });
    const before = store.db.query<{ revision: number; state: string }>("SELECT revision,state FROM browser_machine_calls").get()!;
    const observed = await runtime.invoke("machine.browser.observe", { screenshot: true }, { ...request, vision });
    expect(observed).toMatchObject({
      status: "needs_agent", reason: "BROWSER_ELEMENT_NOT_FOUND",
      captcha: { found: true, kind: "geetest" },
      attachment: { mediaType: "image/png" },
    });
    expect((observed as { coordinateSpace?: { type?: string } }).coordinateSpace?.type).toBe("captcha-region");
    const after = store.db.query<{ revision: number; state: string }>("SELECT revision,state FROM browser_machine_calls").get()!;
    expect(after).toEqual(before);
  } finally {
    vision.close();
    rmSync(root, { recursive: true, force: true });
    store.close();
  }
});

test("the captcha operation is bounded to the visible challenge and requires the original input", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const page = pageFixture();
    page.setCaptcha(captcha());
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, recipe: { steps: [{ type: "fill", selector: "#name", input: "name" }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-input");
    const paused = await runtime.invoke("machine.call", { input: { name: "Alice" } }, request);
    expect(paused).toMatchObject({ status: "needs_agent", reason: "captcha" });
    await expect(runtime.invoke("machine.browser.captcha", { action: { type: "scan" } }, request))
      .rejects.toHaveProperty("code", "BROWSER_MACHINE_CALL_CONFLICT");
    await expect(runtime.invoke("machine.browser.captcha", { action: { type: "clickAt", x: 1000, y: 1000 }, input: { name: "Alice" } }, request))
      .rejects.toHaveProperty("code", "BROWSER_INPUT_INVALID");
    expect(await runtime.invoke("machine.browser.captcha", { action: { type: "scan" }, input: { name: "Alice" } }, request))
      .toMatchObject({ captcha: { found: true } });
    expect(page.captchaActions()).toEqual([]);
  } finally {
    store.close();
  }
});

test("rejects unrelated origins and credentials in browser Machine URLs", () => {
  expect(parseBrowserMachinePublication({ ...base, entryUrl: origin + "/?access_token=private" })).toBeUndefined();
  const foreign = { steps: [{ type: "navigate", url: "https://unrelated.example/" }], verify: receipt };
  expect(parseBrowserMachinePublication({ ...base, recipe: foreign })).toBeUndefined();
});

test("async Operator mailbox lists and calls a cross-system browser Machine only with both bindings", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-browser-machine-db-"));
  const storage = createAsyncStorageProviders({ root, env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await openAsyncBusinessStore(storage);
  try {
    const system = await store.createBusinessSystem({ name: "Browser services" });
    const client = await store.createBusinessSystem({ name: "Shipping" });
    const project = await store.createProject({ name: "Browser services", businessSystemId: system.id });
    const machine = await store.createBusinessUnit({ ...machineFixture(origin), businessSystemId: system.id, projectId: project.id });
    const unit = await store.createBusinessUnit({ id: "shipping", businessSystemId: client.id, kind: "operator", name: "Shipping", status: "ready", metadata: {} });
    const page = pageFixture();
    Object.assign(page.browser, { status: () => ({ state: "ready" }) });
    const browser = new BrowserMachineRuntime(store.db, page.browser);
    const runtime = new AuthoredMachineRuntime({ provider: () => { throw Error("The browser path does not launch Bun inside a container"); },
      prepareSources: async () => undefined, state: asyncAuthoredMachineState(store.db), browser });
    const call = operatorMachines(runtime, store, unit, { id: "shipping-attempt", runId: "shipping-run", unitId: unit.id, attempt: 1, status: "running",
      inputs: [], outputs: [], createdAt: unit.createdAt, updatedAt: unit.updatedAt }, "owner", () => true, () => {})!;
    const bind = (id: string, kind: string, resource: string) => store.db.query(`INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,?,?,?,?)`)
      .run(id, kind, kind, resource, unit.updatedAt);
    await bind(machine.id, "browser_account", "profile");
    expect(await call("machine.list", {}, "list-without-grant")).toMatchObject({ items: [] });
    await expect(call("machine.call", { machineId: machine.id }, "call-without-grant")).rejects.toHaveProperty("code", "BROWSER_MACHINE_ACCESS_ENDED");
    await bind(unit.id, "machine", machine.id);
    expect(await call("machine.list", {}, "list-with-grants")).toMatchObject({ items: [{ id: machine.id, kind: "browser" }] });
    expect(await call("machine.call", { machineId: machine.id, requestId: "shipment" }, "call-with-grants")).toMatchObject({ status: "needs_agent" });
    const mailbox = openOperatorMailbox(undefined, call);
    try {
      const args = { machineId: machine.id, requestId: "shipment" };
      const invoke = (op: string, extra = {}) => mailboxRequest(op, { ...args, ...extra }, { ctl: mailbox.root });
      const catalog = (await invoke("machine.browser.capabilities")).result as { actions: string[] };
      expect(catalog.actions.every(op => op.startsWith("machine.browser."))).toBe(true);
      expect(catalog.actions).toContain("machine.browser.batch");
      expect(await invoke("machine.browser.batch", { actions: [{ type: "snapshot" }] }))
        .toMatchObject({ ok: true, result: { batch: { results: [{ url: origin + "/" }] } } });
      const name = catalog.actions.find(op => op.endsWith("cdp.send"))!;
      expect(await invoke(name, { method: "Page.getFrameTree" })).toMatchObject({ ok: true, result: { status: "needs_agent" } });
      expect(await invoke("browser.capabilities", { sessionId: "ambiguous" })).toMatchObject({ ok: false, error: { code: "CTL_REQUEST_INVALID" } });
    } finally { await mailbox.stop(); mailbox.remove(); }
    await store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=? AND kind='browser_account'").run(unit.updatedAt, machine.id);
    await expect(call("machine.browser.capabilities", { machineId: machine.id }, "expired")).rejects.toHaveProperty("code", "BROWSER_MACHINE_ACCESS_ENDED");
    await expect(call("machine.browser.observe", { machineId: machine.id, requestId: "shipment" }, "revoked-while-waiting"))
      .rejects.toHaveProperty("code", "BROWSER_MACHINE_ACCESS_ENDED");
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
});

test("Operator resumes the exact verified tab and loses that session after revocation", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Shipping" });
    const project = store.createIntake({ name: "Shipping console", business_system_id: system.id, skip_default_units: true });
    const unit = store.createBusinessUnit({ id: "shipping", businessSystemId: system.id, projectId: project.id, kind: "operator",
      name: "Shipping", status: "ready", metadata: {} });
    const page = pageFixture();
    await page.browser.openTab("profile", origin + "/business", "verified-tab");
    await page.browser.openTab("profile", origin + "/sensitive", "unrelated-tab");
    const runtime = new BrowserMachineRuntime(store.db, page.browser);
    const authored = new AuthoredMachineRuntime({ provider: () => { throw Error("Browser session requires no container"); },
      prepareSources: async () => undefined, state: syncAuthoredMachineState(store.db), browser: runtime });
    const signal = (id: string, unitId: string) => store.db.query(`INSERT INTO operator_foreman_signals
      (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,source,dedupe_key,status,created_at,updated_at)
      VALUES (?,'earlier-run','earlier-attempt',?,?,?,'secret_request','blocking','Sign in','resource_dispatch',?,'resolved',?,?)`)
      .run(id, unitId, system.id, project.id, id, unit.updatedAt, unit.updatedAt);
    signal("shipping-signal", unit.id);
    signal("other-signal", "other-operator");
    const ticket = (id: string, signalId: string, status: string, tabId: string) => store.db.query(`INSERT INTO browser_authorizations
      (id,status,config,tab_id,expires,next_poll,poll_seconds,detail) VALUES (?,?,?,?,?,0,5,'')`)
      .run(id,status,JSON.stringify({mode:"web",projectId:project.id,signalId,accountId:"profile",name:"SHIPMENTS",
        match:{origin,pathPrefix:"/business",selector:"#receipt"}}),tabId,unit.updatedAt);
    ticket("approved", "shipping-signal", "applied", "verified-tab");
    ticket("unverified", "shipping-signal", "pending", "unrelated-tab");
    ticket("belongs-to-other", "other-signal", "applied", "unrelated-tab");
    let owned = true;
    const call = operatorMachines(authored, store, unit, { id: "resumed-attempt", runId: "resumed-run", unitId: unit.id, attempt: 1, status: "running",
      inputs: [], outputs: [], createdAt: unit.createdAt, updatedAt: unit.updatedAt }, "owner", () => owned, () => {})!;
    expect(await call("browser.session.list", {}, "before-grant")).toMatchObject({ items: [] });
    store.db.query(`INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,'SHIPMENTS','browser_account','profile',?)`)
      .run(unit.id, unit.updatedAt);
    expect(await call("browser.session.list", {}, "after-grant")).toMatchObject({ items: [{ id: "approved", name: "SHIPMENTS", origin }] });
    Object.assign(page.browser, { status: () => ({ state: "ready" }) });
    const mailbox = openOperatorMailbox(undefined, call);
    try {
      const invoke = (op: string, extra = {}) => mailboxRequest(op, { sessionId: "approved", ...extra }, { ctl: mailbox.root });
      const catalog = (await invoke("browser.session.capabilities")).result as { actions: string[] };
      expect(catalog.actions.every(op => op.startsWith("browser.session."))).toBe(true);
      expect(catalog).toMatchObject({ required: { "browser.session.batch": ["sessionId", "actions"] }, batch: { maxActions: 16 } });
      expect(await invoke("browser.session.batch", { actions: [{ type: "snapshot" }] }))
        .toMatchObject({ ok: true, result: { batch: { results: [{ url: origin + "/business" }] } } });
      const name = catalog.actions.find(op => op.endsWith("cdp.send"))!;
      expect(catalog).toMatchObject({ required: { [name]: ["sessionId", "method"] } });
      expect(await invoke(name, { method: "Page.getFrameTree" })).toMatchObject({ ok: true });
      expect(await invoke("browser.cdp.send", { method: "Page.getFrameTree" })).toMatchObject({ ok: true });
    } finally { await mailbox.stop(); mailbox.remove(); }
    for (const id of ["unverified", "belongs-to-other"]) {
      await expect(call("browser.session.capabilities", { sessionId: id }, "not-granted")).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
      await expect(call("browser.session.observe", { sessionId: id }, "wrong-ticket")).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    }
    expect(await call("browser.session.observe", { sessionId: "approved", accountId: "profile", tabId: "unrelated-tab" }, "observe"))
      .toMatchObject({ page: { url: origin + "/business" } });
    await call("browser.session.step", { sessionId: "approved", action: { type: "click", selector: "#confirm" } }, "click");
    expect(page.clicks()).toBe(1);
    page.setCaptcha(captcha());
    expect(await call("browser.session.captcha", { sessionId: "approved", action: { type: "scan" } }, "captcha-scan"))
      .toMatchObject({ captcha: { found: true, kind: "point-select" } });
    expect(await call("browser.session.captcha", { sessionId: "approved", action: { type: "clickAt", x: 20, y: 30 } }, "captcha-click"))
      .toMatchObject({ captcha: { found: true } });
    page.setCaptcha(undefined);
    store.db.query("UPDATE browser_authorizations SET tab_id='approved' WHERE id='approved'").run();
    page.tabs.set("unrelated-tab",{id:"unrelated-tab",url:origin+"/business",title:"Unrelated"});
    page.revealReceipt("unrelated-tab");
    page.tabs.set("wrong-path",{id:"wrong-path",openerId:"approved",url:origin+"/business-copy",title:"Wrong path"});
    page.revealReceipt("wrong-path");
    page.tabs.set("missing-marker",{id:"missing-marker",openerId:"approved",url:origin+"/business",title:"Signed out"});
    await expect(call("browser.session.observe", { sessionId: "approved" }, "unsafe-recovery"))
      .rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    page.tabs.set("restored-tab",{id:"restored-tab",openerId:"approved",url:origin+"/business",title:"Verified"});
    let waitedForMarker = false;
    let restorationSignal: AbortSignal | undefined;
    page.browser.watchLogin = async (_,id,__,signal) => {
      if (id !== "restored-tab") return;
      waitedForMarker = true;
      restorationSignal = signal;
      setTimeout(() => page.revealReceipt(id),25);
    };
    expect(await call("browser.session.observe", { sessionId: "approved" }, "recovered"))
      .toMatchObject({page:{url:origin+"/business",title:"Verified"}});
    expect(waitedForMarker).toBe(true);
    expect(restorationSignal?.aborted).toBe(true);
    expect(store.db.query("SELECT tab_id FROM browser_authorizations WHERE id='approved'").get()).toEqual({tab_id:"restored-tab"});
    await expect(call("browser.session.step", { sessionId: "approved", action: { type: "navigate", url: "https://unrelated.example/" } }, "out-of-scope"))
      .rejects.toHaveProperty("code", "BROWSER_MACHINE_INVALID");
    owned = false;
    await expect(call("browser.session.observe", { sessionId: "approved" }, "inactive-attempt")).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_ENDED");
    owned = true;
    store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=?").run(unit.updatedAt, unit.id);
    expect(await call("browser.session.list", {}, "after-revocation")).toMatchObject({ items: [] });
    await expect(call("browser.session.observe", { sessionId: "approved" }, "revoked")).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
  } finally {
    store.close();
  }
});

test("only a direct dedicated Operator grant can restore its missing root tab for observation", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  const clock = new FakeClock();
  try {
    const system = store.createBusinessSystem({name:"Direct login"});
    const project = store.createIntake({name:"Shipping",business_system_id:system.id,skip_default_units:true});
    const unit = store.createBusinessUnit({id:"shipping",businessSystemId:system.id,projectId:project.id,
      kind:"operator",name:"Shipping",status:"ready",metadata:{}});
    const sessionId = "authorization";
    const accountId = "web-00000000-0000-4000-8000-123456789abc";
    const config = {mode:"web",projectId:project.id,signalId:sessionId,accountId,name:"SHIPMENTS",entry:origin+"/start",businessOrigin:origin};
    const page = pageFixture();
    const browser = page.browser;
    browser.hasAccount = id => id === accountId;
    browser.sessionHealth = async (_, id) => ({state:page.tabs.has(id) ? "reachable" : "missing", checkedAt:clock.now().toISOString()});
    const runtime = new BrowserMachineRuntime(store.db,browser,clock);
    const caller = {unitId:unit.id,unitRunId:"next-attempt",runId:"next-run",businessSystemId:system.id};
    const call = (op:string,args:Record<string,unknown> = {}) => runtime.operatorSession(op,args,caller,async () => true);
    const observe = () => call("browser.session.observe",{sessionId});
    store.db.query(`INSERT INTO operator_foreman_signals
      (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,source,dedupe_key,status,
       created_at,updated_at,required_resource,requested_action)
      VALUES (?,'earlier','attempt',?,?,?,'resource_request','blocking','Sign in','resource_dispatch',?,'resolved',?,?,?,'browser.authorization.request')`)
      .run(sessionId,unit.id,system.id,project.id,sessionId,unit.updatedAt,unit.updatedAt,config.name);
    store.db.query(`INSERT INTO browser_authorizations (id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
      VALUES (?,'applied',?,?,?,0,5,'confirmed-by-admin')`).run(sessionId,JSON.stringify(config),sessionId,unit.updatedAt);
    const grant = (name:string) => store.db.query(`INSERT INTO business_resource_grants
      (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,?,'browser_account',?,?)`).run(unit.id,name,accountId,unit.updatedAt);
    grant(config.name);
    page.tabs.set("other",{id:"other",url:origin+"/other",title:"Other tab"});
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    store.db.query("INSERT INTO business_resource_resolutions (signal_id,name,kind,resource_id) VALUES (?,?,'browser_account',?)")
      .run(sessionId,config.name,accountId);
    grant("SHARED");
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    store.db.query("DELETE FROM business_resource_grants WHERE binding_name='SHARED'").run();
    expect(await call("browser.session.list")).toMatchObject({items:[{id:sessionId,health:{state:"missing"},recoverable:true}]});
    await expect(call("browser.session.step",{sessionId,action:{type:"click",selector:"#ship"}})).rejects.toHaveProperty("code","BROWSER_SESSION_OBSERVE_REQUIRED");
    expect(page.tabs.size).toBe(1);
    const original = browser.observe;
    let loading = true;
    browser.observe = async (...args) => {
      if (loading) { loading = false; return {id:sessionId, url:"about:blank", title:""}; }
      return original(...args);
    };
    expect(await observe()).toMatchObject({page:{url:config.entry}});
    expect(page.tabs.get(sessionId)?.url).toBe(config.entry);
    expect(page.tabs.get("other")?.url).toBe(origin+"/other");
    expect(page.clicks()).toBe(0);
    page.tabs.get(sessionId)!.url = origin+"/login";
    expect(await observe()).toMatchObject({page:{url:origin+"/login"}});
    page.tabs.get(sessionId)!.url = "https://other.example/";
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    page.tabs.delete(sessionId);
    store.db.query("UPDATE browser_authorizations SET config=?").run(JSON.stringify({...config,entry:"https://other.example/"}));
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    store.db.query("UPDATE browser_authorizations SET config=?").run(JSON.stringify(config));
    store.db.query("UPDATE business_resource_grants SET revoked_at=?").run(unit.updatedAt);
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    expect(page.tabs.size).toBe(1);
  } finally { store.close(); }
});

test("cold Operator observation waits for the committed document and stops on timeout, revocation or redirect", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  const clock = new FakeClock();
  try {
    const system = store.createBusinessSystem({name:"Dormant grant"});
    const project = store.createIntake({name:"Console", business_system_id:system.id, skip_default_units:true});
    const unit = store.createBusinessUnit({id:"cold-operator",businessSystemId:system.id,projectId:project.id,
      kind:"operator",name:"Reader",status:"ready",metadata:{}});
    const sessionId = "cold-session";
    const config = {mode:"web",projectId:project.id,signalId:sessionId,accountId:"profile",name:"CONSOLE",entry:origin+"/start"};
    store.db.query(`INSERT INTO operator_foreman_signals
      (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,source,dedupe_key,status,created_at,updated_at)
      VALUES (?,'earlier','attempt',?,?,?,'resource_request','blocking','Sign in','resource_dispatch',?,'resolved',?,?)`)
      .run(sessionId,unit.id,system.id,project.id,sessionId,unit.updatedAt,unit.updatedAt);
    store.db.query(`INSERT INTO browser_authorizations (id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
      VALUES (?,'applied',?,'confirmed',?,0,5,'confirmed-by-admin')`).run(sessionId,JSON.stringify(config),unit.updatedAt);
    store.db.query(`INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at)
      VALUES (?,?,'browser_account','profile',?)`).run(unit.id,config.name,unit.updatedAt);
    const { browser, tabs, clicks } = pageFixture();
    const tab = {id:"confirmed",url:config.entry,title:"Ready"};
    tabs.set(tab.id,tab);
    const caller = {unitId:unit.id,unitRunId:"attempt",runId:"run",businessSystemId:system.id};
    const runtime = new BrowserMachineRuntime(store.db,browser,clock);
    const observe = () => runtime.operatorSession("browser.session.observe",{sessionId},caller,async () => true);
    let live = false, probes = 0, snapshots = 0;
    browser.hasLiveAuthorizationTab = async () => live;
    const perform = browser.perform;
    browser.perform = async (...args) => {
      snapshots++;
      if (probes < 2) throw new FactoryError("BROWSER_ORIGIN_NOT_GRANTED","The document is still blank");
      return perform(...args);
    };
    browser.observe = async (_,id,condition,scope) => {
      expect(id).toBe(tab.id);
      expect(condition?.origin).toBe(origin);
      expect(scope?.origins).toEqual([origin]);
      // The Chrome target already advertises the destination while the document is blank.
      return {...tab,matches:++probes >= 2};
    };
    expect(await observe()).toMatchObject({page:{title:"Ready"}});
    expect([probes,snapshots]).toEqual([2,1]);
    live = true;
    await observe();
    expect([probes,snapshots]).toEqual([2,2]);
    live = false;
    const start = clock.monotonic();
    browser.observe = async () => ({...tab,matches:false});
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_LOADING");
    expect(clock.monotonic()-start).toBeGreaterThanOrEqual(3);
    expect(clock.monotonic()-start).toBeLessThan(3.2);
    browser.observe = async () => { throw new FactoryError("BROWSER_ORIGIN_NOT_GRANTED","Redirected"); };
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_ORIGIN_NOT_GRANTED");
    browser.observe = async () => {
      store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=?").run(unit.updatedAt,unit.id);
      return {...tab,matches:true};
    };
    await expect(observe()).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    expect([snapshots,clicks()]).toEqual([2,0]);
  } finally { store.close(); }
});

test("Operator uses a manually confirmed business tab without a verification selector", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({name:"Manual browser fixture"});
    const project = store.createIntake({name:"Shipping console",business_system_id:system.id,skip_default_units:true});
    const unit = store.createBusinessUnit({id:"manual-operator",businessSystemId:system.id,projectId:project.id,kind:"operator",
      name:"Shipping",status:"ready",metadata:{}});
    const page = pageFixture();
    const entry = "https://login.example.com/sign-in";
    const config = {mode:"web",projectId:project.id,signalId:"manual-signal",accountId:"profile",name:"SHIPMENTS",entry,businessOrigin:origin};
    const runtime = new BrowserMachineRuntime(store.db,page.browser);
    const caller = {unitId:unit.id,unitRunId:"resumed-attempt",runId:"resumed-run",businessSystemId:system.id};
    const call = (op:string,args:Record<string,unknown> = {}) => runtime.operatorSession(op,args,caller,async () => true);
    const sessionId = "manual-login";
    const tabId = "confirmed-tab";
    page.tabs.set(tabId,{id:tabId,openerId:sessionId,url:origin+"/shipping",title:"Confirmed"});
    page.tabs.set("same-site",{id:"same-site",openerId:sessionId,url:origin+"/shipping",title:"Unconfirmed sibling"});
    page.revealReceipt("same-site");
    store.db.query(`INSERT INTO operator_foreman_signals
      (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,source,dedupe_key,status,created_at,updated_at)
      VALUES (?,'earlier-run','earlier-attempt',?,?,?,'secret_request','blocking','Sign in','resource_dispatch',?,'resolved',?,?)`)
      .run(config.signalId,unit.id,system.id,project.id,config.signalId,unit.updatedAt,unit.updatedAt);
    store.db.query(`INSERT INTO browser_authorizations (id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
      VALUES (?,'pending',?,?,?,0,5,'')`).run(sessionId,JSON.stringify(config),tabId,unit.updatedAt);
    expect(await call("browser.session.list")).toMatchObject({items:[]});
    store.db.query(`INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at)
      VALUES (?,'SHIPMENTS','browser_account','profile',?)`).run(unit.id,unit.updatedAt);
    expect(await call("browser.session.list")).toMatchObject({items:[]});
    store.db.query("UPDATE browser_authorizations SET status='finishing',detail='confirmed-by-admin' WHERE id=?").run(sessionId);
    const expected = {items:[{id:sessionId,name:config.name,origin}]};
    expect(await call("browser.session.list")).toMatchObject(expected);

    const card = store.createHumanActionCard({kind:"browser_authorization",title:"Authorize",summary:config.name,sourceRef:sessionId,
      projectId:project.id,businessSystemId:system.id,idempotencyKey:"browser-auth:"+sessionId,payload:{},answerSchema:{}});
    store.db.query("UPDATE human_action_cards SET status='applied',answered_by='admin',answer=? WHERE id=?")
      .run(JSON.stringify({state:"available",confirmedBy:"admin"}),card.id);
    store.db.query("UPDATE browser_authorizations SET status='applied',detail='Ready' WHERE id=?").run(sessionId);
    expect(await call("browser.session.list")).toMatchObject(expected);
    expect(await call("browser.session.observe",{sessionId,accountId:"other-account",tabId:"same-site"})).toMatchObject({page:{title:"Confirmed"}});
    await call("browser.session.step",{sessionId,action:{type:"click",selector:"#open"}});
    expect(page.clicks()).toBe(1);
    await expect(call("browser.session.step",{sessionId,action:{type:"navigate",url:entry}})).rejects.toHaveProperty("code","BROWSER_MACHINE_INVALID");

    page.tabs.get(tabId)!.url = entry;
    await expect(call("browser.session.observe",{sessionId})).rejects.toMatchObject({
      code: "BROWSER_SESSION_UNAVAILABLE", message: expect.stringContaining("离开获准站点"),
    });
    const original = page.tabs.get(tabId)!;
    page.tabs.delete(tabId);
    expect(await call("browser.session.list")).toMatchObject(expected);
    await expect(call("browser.session.observe",{sessionId})).rejects.toMatchObject({
      code: "BROWSER_SESSION_UNAVAILABLE", message: expect.stringContaining("关闭或丢失"),
    });
    expect(page.tabs.has(tabId)).toBe(false);
    expect(page.clicks()).toBe(1);
    page.tabs.set(tabId, original);
    store.db.query("UPDATE browser_authorizations SET config=? WHERE id=?")
      .run(JSON.stringify({...config,match:{origin,pathPrefix:"/shipping",selector:"#receipt"}}),sessionId);
    await expect(call("browser.session.observe",{sessionId})).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    expect(store.db.query("SELECT tab_id FROM browser_authorizations WHERE id=?").get(sessionId)).toEqual({tab_id:tabId});
    page.tabs.get(tabId)!.url = origin+"/shipping";
    store.db.query("UPDATE business_resource_grants SET resource_id='different-account' WHERE unit_id=?").run(unit.id);
    expect(await call("browser.session.list")).toMatchObject({items:[]});
    await expect(call("browser.session.observe",{sessionId})).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    store.db.query("UPDATE business_resource_grants SET resource_id='profile',revoked_at=? WHERE unit_id=?").run(unit.updatedAt,unit.id);
    expect(await call("browser.session.list")).toMatchObject({items:[]});
    await expect(call("browser.session.observe",{sessionId})).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
    store.db.query("UPDATE business_resource_grants SET revoked_at=NULL WHERE unit_id=?").run(unit.id);
    store.db.query("UPDATE browser_authorizations SET status='cancelled' WHERE id=?").run(sessionId);
    expect(await call("browser.session.list")).toMatchObject({items:[]});
    await expect(call("browser.session.observe",{sessionId})).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
  } finally { store.close(); }
});

const chrome = process.env.MAO_TEST_CHROME_EXECUTABLE;

if (chrome) test("a temporary Operator program observes a canvas-only change with no viewer and releases capture on revocation", {timeout:60_000}, async () => {
  const temp=mkdtempSync(join(tmpdir(),"mao-private-vision-"));
  const store=new SqliteStore(":memory:",":memory:");
  const site=Bun.serve({port:0,hostname:"127.0.0.1",fetch:()=>new Response(
    '<canvas id="display" width="380" height="240"></canvas><script>const c=display.getContext("2d");c.fillStyle="navy";c.fillRect(0,0,380,240);display.onclick=()=>{c.fillStyle="gold";c.fillRect(100,60,180,100)}</script>',
    {headers:{"content-type":"text/html"}})});
  const browser=new ManagedBrowser({root:temp,executable:chrome,allowLoopback:true});
  const machine=machineFixture(site.url.origin);
  let granted=true;
  const ctx={...context(machine,"private-vision"),active:async()=>granted};
  const business=new BrowserMachineRuntime(store.db,browser);
  const mailbox=openOperatorMailbox(undefined, async (op,args,_id,vision)=>{
    if (op.startsWith("browser.watch.")) return vision!.command(op,args);
    return business.invoke(op,args,{...ctx,vision});
  });
  const client=writePlatformContract(join(temp,"contract"),"operator");
  const guest=join(temp,"program");
  mkdirSync(guest,{mode:0o777});
  const ready=join(guest,"ready.json"), program=join(guest,"observer.mjs"), received=join(guest,"received");
  let child:ReturnType<typeof Bun.spawn>|undefined;
  const until=async(test:()=>boolean,ms:number)=>{const limit=Date.now()+ms;while (!test() && Date.now()<limit) await new Promise(r=>setTimeout(r,25));expect(test()).toBe(true);};
  try {
    browser.setEnabled(true);
    await until(()=>browser.status().state==="ready",15000);
    browser.createAccount({id:"profile",name:"Profile"});
    const handoff=await business.invoke("machine.call",{},ctx);
    expect(handoff.status).toBe("needs_agent");
    await Bun.write(program,`
      import {pathToFileURL} from "node:url";
      import {join} from "node:path";
      import {readFile,writeFile,rename} from "node:fs/promises";
      const publish=async(path,value)=>{await writeFile(path+".tmp",value);await rename(path+".tmp",path);};
      import {createHash} from "node:crypto";
      const {mountVisualWatcher,request}=await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT,"machine.mjs")));
      const target={machineId:"browser-example",requestId:"private-vision"};
      const {attachment}=await request("machine.browser.observe",{...target,screenshot:true});
      const hash=async path=>createHash("sha256").update(await readFile(path)).digest("hex");
      const baseline=await hash(join(process.env.MAO_OPERATOR_MAILBOX,attachment.path));
      let notified=false;
      const watcher=await mountVisualWatcher(target,async({screenshot,notify})=>{
        const current=await hash(await screenshot());
        if(!notified && current!==baseline){notified=true;await notify("Canvas changed");}
      });
      await publish(process.env.READY_FILE,JSON.stringify({id:watcher.watchId,width:attachment.width,height:attachment.height}));
      for await(const notice of watcher.notices()){await publish(process.env.RECEIVED_FILE,notice.message);break;}
      await watcher.done;
      try{await watcher.screenshot();process.exit(4)}catch(err){if(err.code!=="BROWSER_WATCH_ENDED")throw err;}
    `);
    const image=process.env.MAO_TEST_VISION_IMAGE;
    const argv=image ? [process.env.MAO_PODMAN_EXECUTABLE || "podman","run","--rm","--pull=never","--network","none","--read-only",
      "--mount","type=bind,source="+guest+",target=/work",
      "--mount","type=bind,source="+client+",target=/factory/ctl/platform,readonly",
      "--mount","type=bind,source="+join(mailbox.root,"requests")+",target=/factory/operator/requests",
      "--mount","type=bind,source="+join(mailbox.root,"responses")+",target=/factory/operator/responses,readonly",
      "-e","MAO_OPERATOR_MAILBOX=/factory/operator","-e","MAO_PLATFORM_CONTRACT_ROOT=/factory/ctl/platform",
      "-e","READY_FILE=/work/ready.json","-e","RECEIVED_FILE=/work/received","--entrypoint","bun",image,"/work/observer.mjs"] : [process.execPath,program];
    child=Bun.spawn(argv,{env:{...process.env,MAO_OPERATOR_MAILBOX:mailbox.root,MAO_PLATFORM_CONTRACT_ROOT:client,READY_FILE:ready,RECEIVED_FILE:received},stdout:"ignore",stderr:"ignore"});
    await until(()=>existsSync(ready),15000);
    const info=await Bun.file(ready).json() as {id:string;width:number;height:number};
    expect(info.width).toBeGreaterThan(1000);
    await business.invoke("machine.browser.step",{step:{type:"click",selector:"#display"}},ctx);
    await until(()=>existsSync(received),10000);
    expect(await Bun.file(received).text()).toBe("Canvas changed");
    granted=false; browser.grantsChanged();
    expect(await Promise.race([child.exited,new Promise(resolve=>setTimeout(()=>resolve(-1),5000))])).toBe(0);
    expect(await Bun.file(join(mailbox.root,"responses","visual",info.id+".json")).json()).toMatchObject({state:"ended"});
  } finally {
    if (child?.exitCode===null) child.kill();
    await mailbox.stop();mailbox.remove();await browser.close();site.stop();store.close();
    rmSync(temp,{recursive:true,force:true,maxRetries:3});
  }
});
if (chrome) test("the agent solves a verification gate and point-select challenge, then the original run completes exactly once", { timeout: 90_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-browser-captcha-agent-"));
  const store = new SqliteStore(":memory:", ":memory:");
  let orders = 0;
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/order" && request.method === "POST") {
      orders += 1;
      return new Response(`<title>Verification</title>
        <div id="gate" class="verify-gate"><p>验证已过期，是否重新进行验证或停留在当前页面？</p>
          <button id="revalidate">重新验证</button></div>
        <div id="challenge" style="display:none"><div class="geetest_holder" style="padding:12px">
          <p>请点击图中的目标</p><div class="geetest_item_wrap" id="puzzle" style="width:300px;height:200px;background:#d8d8d8">puzzle</div>
          <button class="geetest_commit" id="commit" style="width:100px;height:40px">确认</button></div></div>
        <div id="receipt" style="display:none">Confirmed</div>
        <script>
          const gate=document.getElementById('gate'), challenge=document.getElementById('challenge'), receipt=document.getElementById('receipt');
          document.getElementById('revalidate').onclick=()=>{gate.style.display='none';challenge.style.display='block'};
          const puzzle=document.getElementById('puzzle'); let hit=false;
          puzzle.onclick=()=>{hit=true;puzzle.textContent='selected'};
          document.getElementById('commit').onclick=()=>{if(!hit)return;challenge.style.display='none';setTimeout(()=>{receipt.style.display='block'},300)};
        </script>`, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    return new Response('<title>Order</title><form action="/order" method="post"><button id="submit">Submit order</button></form>',
      { headers: { "content-type": "text/html; charset=utf-8" } });
  } });
  const origin = `http://127.0.0.1:${site.port}`;
  const browser = new ManagedBrowser({ root: temp, executable: chrome, allowLoopback: true });
  const visionRoot = join(temp, "mailbox");
  const vision = new AttemptBrowserVision(visionRoot);
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  try {
    browser.setEnabled(true);
    const deadline = Date.now() + 20_000;
    while (["starting", "installing"].includes(browser.status().state) && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    expect(browser.status()).toMatchObject({ state: "ready" });
    browser.createAccount({ id: "profile", name: "Captcha profile" });
    const system = store.createBusinessSystem({ name: "Captcha shipping" });
    const project = store.createIntake({ name: "Captcha shipping", business_system_id: system.id, skip_default_units: true });
    const now = new Date().toISOString();
    const machine = store.createBusinessUnit({
      id: "browser-example", name: "Browser example", kind: "machine", status: "ready",
      businessSystemId: system.id, projectId: project.id, machineRef: "browser://machine/browser-example",
      metadata: { browserMachine: { accountId: "profile", entryUrl: origin, access: "system" } },
    });
    const unit = store.createBusinessUnit({
      id: "shipping", businessSystemId: system.id, projectId: project.id, kind: "operator",
      name: "Shipping", status: "ready", metadata: {},
    });
    store.db.query("INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,?,?,?,?)")
      .run(machine.id, "profile", "browser_account", "profile", now);
    const browserRuntime = new BrowserMachineRuntime(store.db, browser);
    const publication = parseBrowserMachinePublication({
      projectId: project.id, accountId: "profile", entryUrl: origin, name: "Captcha example",
      recipe: { steps: [{ type: "click", selector: "#submit", receipt: { origin, selector: "#receipt" } }], verify: { origin, selector: "#receipt" } },
    });
    expect(publication).toBeDefined();
    await browserRuntime.initRecipe(machine.id, publication!.recipe);
    const authored = new AuthoredMachineRuntime({
      provider: () => { throw Error("The browser path does not launch a container"); },
      prepareSources: async () => undefined, state: syncAuthoredMachineState(store.db), browser: browserRuntime,
    });
    const attempt = { id: "captcha-attempt", runId: "captcha-run", unitId: unit.id, attempt: 1, status: "running" as const, inputs: [], outputs: [], createdAt: unit.createdAt, updatedAt: unit.updatedAt };
    const call = operatorMachines(authored, store, unit, attempt, "owner", () => true, (event, data) => { logs.push({ event, data }); })!;
    const input = { orderId: "A-1" };
    const paused = await call("machine.call", { machineId: machine.id, requestId: "captcha-order", input }, "first");
    expect(paused).toMatchObject({ status: "needs_agent", reason: "captcha", uncertainStep: true });
    expect(orders).toBe(1);
    const pausedLog = logs.find((entry) => entry.event === "operator.machine.call.finished" && entry.data.status === "needs_agent");
    expect(pausedLog?.data).toMatchObject({ reason: "captcha", uncertainStep: true, captcha: { found: true } });

    const gate = await call("machine.browser.captcha", { machineId: machine.id, requestId: "captcha-order", input, action: { type: "scan" } }, "scan-gate");
    expect(gate).toMatchObject({ status: "needs_agent", reason: "captcha", captcha: { found: true, kind: "verification-gate" } });
    await call("machine.browser.captcha", { machineId: machine.id, requestId: "captcha-order", input, action: { type: "open" } }, "open-gate");
    const scanned = await call("machine.browser.captcha", { machineId: machine.id, requestId: "captcha-order", input, action: { type: "scan", settleMs: 300 } }, "scan-captcha");
    const scannedCaptcha = (scanned as { captcha: { itemBox?: { x: number; y: number; width: number; height: number } } }).captcha;
    expect(scannedCaptcha).toMatchObject({ found: true, kind: "geetest" });
    expect(scannedCaptcha.itemBox).toBeDefined();
    const looked = await call("machine.browser.captcha", { machineId: machine.id, requestId: "captcha-order", input, action: { type: "look" } }, "look-captcha", vision);
    const look = looked as { attachment: { path: string; width: number }; coordinateSpace?: { type?: string; origin?: { x: number; y: number } } };
    expect(look.attachment.width).toBeGreaterThan(0);
    expect(existsSync(join(visionRoot, look.attachment.path))).toBe(true);
    expect(look.coordinateSpace?.type).toBe("captcha-region");
    expect(typeof look.coordinateSpace?.origin?.x).toBe("number");
    expect(typeof look.coordinateSpace?.origin?.y).toBe("number");
    const item = scannedCaptcha.itemBox!;
    await call("machine.browser.captcha", {
      machineId: machine.id, requestId: "captcha-order", input,
      action: { type: "clickAt", x: item.x + item.width / 2, y: item.y + item.height / 2 },
    }, "click-captcha");
    const committed = await call("machine.browser.captcha", { machineId: machine.id, requestId: "captcha-order", input, action: { type: "commit" } }, "commit-captcha");
    expect(committed).toMatchObject({ captcha: { found: false } });
    const completed = await call("machine.call", { machineId: machine.id, requestId: "captcha-order", input }, "resume");
    expect(completed).toMatchObject({ status: "completed" });
    expect(orders).toBe(1);
    const state = JSON.parse(store.db.query<{ state: string }>("SELECT state FROM browser_machine_calls").get()!.state);
    expect(state.steps).toEqual([{ type: "click", selector: "#submit", receipt: { origin, selector: "#receipt" } }]);
    expect(await call("machine.call", { machineId: machine.id, requestId: "captcha-order", input }, "replay")).toMatchObject({ status: "completed" });
    expect(orders).toBe(1);
    expect(logs.some((entry) => entry.event === "operator.browser.captcha")).toBe(true);
  } finally {
    vision.close();
    await browser.close();
    site.stop();
    store.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});
if (chrome) test("resumes a first-step CAPTCHA pause on the original entry page without navigating again", { timeout: 60_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-browser-captcha-entry-"));
  const store = new SqliteStore(":memory:", ":memory:");
  let entryGets = 0;
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
    entryGets += 1;
    return new Response(`<title>Entry gate</title>
      <div id="gate" class="verify-gate"><p>验证已过期，是否重新进行验证或停留在当前页面？</p>
        <button id="revalidate">重新验证</button></div>
      <div id="challenge" style="display:none"><div class="geetest_holder" style="padding:12px">
        <p>请点击图中的目标</p><div class="geetest_item_wrap" id="puzzle" style="width:300px;height:200px;background:#ddd">puzzle</div>
        <button class="geetest_commit" id="commit" style="width:100px;height:40px">确认</button></div></div>
      <button id="go">Go</button><div id="ready" style="display:none">Ready</div>
      <script>
        const gate=document.getElementById('gate'), challenge=document.getElementById('challenge'), ready=document.getElementById('ready');
        document.getElementById('revalidate').onclick=()=>{gate.style.display='none';challenge.style.display='block'};
        const puzzle=document.getElementById('puzzle'); let hit=false;
        puzzle.onclick=()=>{hit=true;puzzle.textContent='selected'};
        document.getElementById('commit').onclick=()=>{if(!hit)return;challenge.style.display='none'};
        document.getElementById('go').onclick=()=>{ready.style.display='block'};
      </script>`, { headers: { "content-type": "text/html; charset=utf-8" } });
  } });
  const origin = `http://127.0.0.1:${site.port}`;
  const browser = new ManagedBrowser({ root: temp, executable: chrome, allowLoopback: true });
  try {
    browser.setEnabled(true);
    const deadline = Date.now() + 20_000;
    while (["starting", "installing"].includes(browser.status().state) && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    browser.createAccount({ id: "profile", name: "Entry profile" });
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, browser);
    const receipt = { origin, selector: "#ready" };
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, entryUrl: origin, recipe: { steps: [{ type: "click", selector: "#go", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-entry");
    const paused = await runtime.invoke("machine.call", {}, request);
    expect(paused).toMatchObject({ status: "needs_agent", reason: "captcha", checkpoint: 0, uncertainStep: false });
    expect(entryGets).toBe(1);
    await runtime.invoke("machine.browser.captcha", { action: { type: "open" } }, request);
    const scanned = await runtime.invoke("machine.browser.captcha", { action: { type: "scan", settleMs: 300 } }, request);
    const item = (scanned as { captcha: { itemBox: { x: number; y: number; width: number; height: number } } }).captcha.itemBox;
    await runtime.invoke("machine.browser.captcha", { action: { type: "clickAt", x: item.x + item.width / 2, y: item.y + item.height / 2 } }, request);
    await runtime.invoke("machine.browser.captcha", { action: { type: "commit" } }, request);
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "completed" });
    expect(entryGets).toBe(1);
    expect(store.db.query<{ state: string }>("SELECT state FROM browser_machine_calls").get()!.state).toContain('"entered":true');
  } finally {
    await browser.close();
    site.stop();
    store.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});

if (chrome) test("does not pause on an ordinary carousel slider", { timeout: 45_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-browser-carousel-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(`<title>Carousel</title>
      <div class="slider"><div class="slide">One</div><div class="slide">Two</div></div>
      <button id="go">Go</button><div id="done" style="display:none">Done</div>
      <script>document.getElementById('go').onclick=()=>{document.getElementById('done').style.display='block'}</script>`,
      { headers: { "content-type": "text/html; charset=utf-8" } });
  } });
  const origin = `http://127.0.0.1:${site.port}`;
  const browser = new ManagedBrowser({ root: temp, executable: chrome, allowLoopback: true });
  try {
    browser.setEnabled(true);
    const deadline = Date.now() + 20_000;
    while (["starting", "installing"].includes(browser.status().state) && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    browser.createAccount({ id: "profile", name: "Carousel profile" });
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, browser);
    const receipt = { origin, selector: "#done" };
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, entryUrl: origin, recipe: { steps: [{ type: "click", selector: "#go", receipt }], verify: receipt },
    })!.recipe);
    expect(await runtime.invoke("machine.call", {}, context(machine, "carousel"))).toMatchObject({ status: "completed" });
  } finally {
    await browser.close();
    site.stop();
    store.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});

if (chrome) test("drags a slider CAPTCHA inside the scanned box and commits it", { timeout: 60_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-browser-captcha-drag-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(`<title>Slider</title>
    <div class="geetest_holder" style="padding:12px"><p>拖动滑块完成拼图</p>
      <div class="geetest_item_wrap" id="track" style="width:300px;height:60px;background:#ddd">slider</div>
      <button class="geetest_commit" id="commit" style="width:100px;height:40px">确认</button></div>
    <button id="go">Go</button><div id="done" style="display:none">Done</div>
    <script>
      let dragged=false;
      document.addEventListener('mousemove',event=>{if(event.buttons===1)dragged=true});
      document.getElementById('commit').onclick=()=>{if(dragged)document.querySelector('.geetest_holder').style.display='none'};
      document.getElementById('go').onclick=()=>{document.getElementById('done').style.display='block'};
    </script>`, { headers: { "content-type": "text/html; charset=utf-8" } }) });
  const origin = `http://127.0.0.1:${site.port}`;
  const browser = new ManagedBrowser({ root: temp, executable: chrome, allowLoopback: true });
  try {
    browser.setEnabled(true);
    const deadline = Date.now() + 20_000;
    while (["starting", "installing"].includes(browser.status().state) && Date.now() < deadline) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    browser.createAccount({ id: "profile", name: "Drag profile" });
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, browser);
    const receipt = { origin, selector: "#done" };
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, entryUrl: origin, recipe: { steps: [{ type: "click", selector: "#go", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-drag");
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "needs_agent", reason: "captcha" });
    const scanned = await runtime.invoke("machine.browser.captcha", { action: { type: "scan", settleMs: 300 } }, request);
    const captchaScan = (scanned as { captcha: { itemBox: { x: number; y: number; width: number; height: number } | null; box: { x: number; y: number; width: number; height: number } } }).captcha;
    const box = captchaScan.itemBox ?? captchaScan.box;
    const y = box.y + box.height / 2;
    await runtime.invoke("machine.browser.captcha", { action: { type: "drag", fromX: box.x + 20, fromY: y, toX: box.x + box.width - 20, toY: y } }, request);
    await runtime.invoke("machine.browser.captcha", { action: { type: "commit" } }, request);
    expect(await runtime.invoke("machine.browser.captcha", { action: { type: "scan" } }, request)).toMatchObject({ captcha: { found: false } });
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "completed" });
  } finally {
    await browser.close();
    site.stop();
    store.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});

if (chrome) test("fills an image-code CAPTCHA input and commits it", { timeout: 60_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-browser-captcha-fill-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    if (new URL(request.url).pathname === "/captcha.png") {
      return new Response(png, { headers: { "content-type": "image/png" } });
    }
    return new Response(`<title>Image code</title>
      <div class="verify-box"><img src="/captcha.png" style="width:120px;height:40px"><input id="code"><button id="confirm">确认</button></div>
      <button id="go">Go</button><div id="done" style="display:none">Done</div>
      <script>
        document.getElementById('confirm').onclick=()=>{if(document.getElementById('code').value==='a1b2')document.querySelector('.verify-box').style.display='none'};
        document.getElementById('go').onclick=()=>{document.getElementById('done').style.display='block'};
      </script>`, { headers: { "content-type": "text/html; charset=utf-8" } });
  } });
  const origin = `http://127.0.0.1:${site.port}`;
  const browser = new ManagedBrowser({ root: temp, executable: chrome, allowLoopback: true });
  try {
    browser.setEnabled(true);
    const deadline = Date.now() + 20_000;
    while (["starting", "installing"].includes(browser.status().state) && Date.now() < deadline) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    browser.createAccount({ id: "profile", name: "Fill profile" });
    const machine = machineFixture(origin);
    const runtime = new BrowserMachineRuntime(store.db, browser);
    const receipt = { origin, selector: "#done" };
    await runtime.initRecipe(machine.id, parseBrowserMachinePublication({
      ...base, entryUrl: origin, recipe: { steps: [{ type: "click", selector: "#go", receipt }], verify: receipt },
    })!.recipe);
    const request = context(machine, "captcha-fill");
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "needs_agent", reason: "captcha" });
    await runtime.invoke("machine.browser.captcha", { action: { type: "fill", text: "a1b2" } }, request);
    await runtime.invoke("machine.browser.captcha", { action: { type: "commit" } }, request);
    expect(await runtime.invoke("machine.browser.captcha", { action: { type: "scan" } }, request)).toMatchObject({ captcha: { found: false } });
    expect(await runtime.invoke("machine.call", {}, request)).toMatchObject({ status: "completed" });
  } finally {
    await browser.close();
    site.stop();
    store.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
});

if (chrome) test("runs the repair and replay through a real Chrome page", { timeout: 30_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-browser-machine-"));
  const store = new SqliteStore(":memory:", ":memory:");
  let actions = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/receipt") {
      actions++;
      return new Response('<main id="receipt">Confirmed</main>', { headers: { "content-type": "text/html" } });
    }
    return new Response('<form action="/receipt" method="post"><button id="new-submit">Confirm</button></form>', { headers: { "content-type": "text/html" } });
  } });
  const browser = new ManagedBrowser({ root: temp, executable: chrome, allowLoopback: true });
  try {
    browser.setEnabled(true);
    const deadline = Date.now() + 15_000;
    while (["starting", "installing"].includes(browser.status().state) && Date.now() < deadline) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(browser.status()).toMatchObject({ state: "ready" });
    const account = browser.createAccount({ name: "Example account" });
    const origin = `http://127.0.0.1:${server.port}`;
    const machine = machineFixture(origin);
    machine.metadata.browserMachine.accountId = account.id;
    const receipt = { origin, selector: "#receipt", pathPrefix: "/receipt" };
    const runtime = new BrowserMachineRuntime(store.db, browser);
    const publication = parseBrowserMachinePublication({ ...base, accountId: account.id, entryUrl: origin, recipe: {
      steps: [{ type: "click", selector: "#old-submit", receipt }], verify: receipt,
    } });
    await runtime.initRecipe(machine.id, publication?.recipe);
    const first = context(machine, "initial");
    const handoff = await runtime.invoke("machine.call", {}, first);
    expect(handoff).toMatchObject({ status: "needs_agent", checkpoint: 0 });
    expect(await runtime.invoke("machine.browser.batch", { actions: [
      { type: "snapshot" }, { type: "script", expression: "document.querySelector('button').textContent" },
    ] }, first)).toMatchObject({ checkpoint: 0, batch: { results: [
      { elements: [{ selector: "#new-submit", label: "Confirm" }] }, { value: "Confirm" },
    ] } });
    await runtime.invoke("machine.browser.step", { step: { type: "click", selector: "#new-submit", receipt } }, first);
    expect(await runtime.invoke("machine.browser.repair", { verify: receipt }, first)).toMatchObject({ status: "completed", promoted: true });
    expect(await runtime.invoke("machine.call", {}, context(machine, "later"))).toMatchObject({ status: "completed" });
    expect(actions).toBe(2);
  } finally {
    await browser.close();
    server.stop();
    store.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
