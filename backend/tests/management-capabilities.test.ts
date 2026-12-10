import { expect, test } from "bun:test";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { createForemanResearchGateway, ForemanResearchError } from "../src/foreman-research";
import { request } from "../src/legacy/factoryctl";
import { machineDevelopmentOperations, isMachineDevelopmentRead } from "../src/machine-development";
import { managementCapabilities, managementCapabilityDocument } from "../src/management-capabilities";
import { promptText } from "../src/prompt-catalog";
import { FactoryError } from "../src/legacy/errors";

test("the management catalog covers Foreman, Machine development and maintenance operations without stale readback links", async () => {
  const source = await Bun.file(join(import.meta.dir, "../src/foreman-mailbox.ts")).text();
  const router = source.slice(source.indexOf("function operation("), source.indexOf("function reported("));
  const direct = source.slice(source.indexOf("const execute = async (command: CtlRequest"));
  const registered = new Set([...`${router}\n${direct}`.matchAll(/(?:\bop === |\bcase )"([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)"/g)].map((match) => match[1]));
  const maintenance = await Bun.file(join(import.meta.dir, "../src/factory-maintenance.ts")).text();
  const maintained = [...maintenance.matchAll(/\bop (?:===|!==) "(maintenance(?:\.[a-z]+)+)"/g)].map((match) => match[1]);
  const actual = [...new Set([...registered, ...machineDevelopmentOperations, ...maintained])].sort();
  expect([...managementCapabilities.keys()].sort()).toEqual(actual);
  expect(managementCapabilityDocument({}).items).toHaveLength(actual.length);
  for (const entry of managementCapabilities.values()) {
    expect(entry.execution.identities.length).toBeGreaterThan(0);
    expect(new Set([...entry.parameters.required, ...entry.parameters.optional]).size).toBe(entry.parameters.required.length + entry.parameters.optional.length);
    for (const operation of entry.readBack.slice(1)) expect(managementCapabilities.has(operation)).toBe(true);
    if (entry.execution.channel === "machine-development") expect(entry.effect === "read").toBe(isMachineDevelopmentRead(entry.op));
  }
  for (const locale of ["en-US", "zh-CN"] as const) {
    expect(promptText(locale, "foreman.mailboxContract")).toContain("management.capabilities");
    expect(promptText(locale, "foreman.mailboxContract")).toContain("management.help");
    expect(promptText(locale, "foreman.mailboxContract")).toContain(locale === "zh-CN" ? "控制面通信" : "control-plane communication");
  }
  expect(promptText("zh-CN", "foreman.planContract")).toContain("邮箱请求是控制面通信");
  expect(promptText("en-US", "foreman.planContract")).toContain("Mailbox requests are control-plane communication");
  expect(managementCapabilities.get("research.browser.open")?.description).toContain("匿名");
});

test("the planned Foreman can discover operation contracts without acquiring write access", async () => {
  const mailbox = openForemanMailbox({ inboxId: "catalog", systems: new Set(["fixture"]), projectSystem: () => undefined, canWrite: () => false },
    async () => { throw new Error("a catalog query must never dispatch an operation"); });
  try {
    const query = (op: string, args: Record<string, unknown>) => request(op, args, { ctl: mailbox.root, timeoutMs: 5000 });
    const discovered = await query("management.capabilities", { prefix: "business.run" });
    expect(discovered.ok).toBe(true);
    const entries = (discovered.result as { items: Array<{ op: string; effect: string; available: boolean }> }).items;
    expect(entries.find(({ op }) => op === "business.run.show")).toMatchObject({ effect: "read", available: true });
    expect(entries.find(({ op }) => op === "business.run.parameters")).toMatchObject({ effect: "read", available: true });
    expect(entries.find(({ op }) => op === "business.run.retry")).toMatchObject({ effect: "write", available: false });
    expect(await query("management.help", { op: "business.run" })).toMatchObject({ result: { items: [{
      parameters: { required: ["systemId"], optional: ["inputs", "parameters", "mode", "verificationFor"] }, available: false,
    }] } });
    expect(await query("business.run.parameters", { systemId: "out-of-scope" })).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    expect(await query("management.help", { op: "business.bind" })).toMatchObject({ result: { items: [{ readBack: ["result", "business.units"], available: false }] } });
    expect(await query("business.bind", { systemId: "fixture", unitId: "one", harness: "codex" })).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    expect(mailbox.operationCount).toBe(0);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("the planned Foreman can use external research while MAO writes remain fenced", async () => {
  const mailbox = openForemanMailbox({
    inboxId: "research",
    systems: new Set(["fixture"]),
    projectSystem: () => undefined,
    canWrite: () => false,
    research: { execute: async (op, args) => ({ op, args, evidence: { digest: "sha256:test" } }) },
  }, async () => { throw new Error("research test must not dispatch business HTTP"); });
  try {
    const query = (op: string, args: Record<string, unknown>) => request(op, args, { ctl: mailbox.root, timeoutMs: 5000 });
    expect(await query("management.help", { op: "research.fetch" })).toMatchObject({ result: { items: [{ available: true }] } });
    expect(await query("research.fetch", { url: "https://example.com" })).toMatchObject({ ok: true, result: { evidence: { digest: "sha256:test" } } });
    expect(await query("business.bind", { systemId: "fixture", unitId: "one", harness: "codex" })).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("planned research deduplicates successful calls without a turn research budget", async () => {
  let calls = 0;
  const mailbox = openForemanMailbox({
    inboxId: "research-budget",
    systems: new Set(["fixture"]),
    projectSystem: () => undefined,
    canWrite: () => false,
    research: { execute: async () => { calls++; return { evidence: { digest: "sha256:cached" } }; } },
  }, async () => { throw new Error("research test must not dispatch business HTTP"); });
  try {
    const query = (_id: number, args: Record<string, unknown>) => request("research.fetch", args, { ctl: mailbox.root, timeoutMs: 5000 });
    const first = await query(1, { url: "https://example.com" });
    const second = await query(2, { url: "https://example.com" });
    expect(first).toMatchObject({ ok: true, result: { evidence: { digest: "sha256:cached" } } });
    expect(second).toMatchObject({ ok: true, result: { evidence: { digest: "sha256:cached" } }, error: null });
    expect(calls).toBe(1);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("planned research keeps retrying transient failures without a turn retry limit", async () => {
  let calls = 0;
  const mailbox = openForemanMailbox({
    inboxId: "research-timeouts",
    systems: new Set(["fixture"]),
    projectSystem: () => undefined,
    canWrite: () => false,
    research: { execute: async () => { calls++; throw new ForemanResearchError("RESEARCH_TIMEOUT", "研究搜索超时"); } },
  }, async () => { throw new Error("research test must not dispatch business HTTP"); });
  try {
    const query = (_id: number) => request("research.search", { query: "热点", maxResults: 1 }, { ctl: mailbox.root, timeoutMs: 5000 });
    const results = await Promise.all(Array.from({ length: 9 }, (_, index) => query(index + 1)));
    const researchDetail = (result: typeof results[number]) => {
      const detail = result.error?.detail;
      return detail && typeof detail === "object" && !Array.isArray(detail)
        ? (detail as { research?: { retryable?: unknown; limited?: unknown } }).research
        : undefined;
    };
    expect(results.every((result) => result.ok === false && result.error?.code === "RESEARCH_TIMEOUT")).toBe(true);
    expect(results.every((result) => researchDetail(result)?.retryable === true)).toBe(true);
    expect(results.every((result) => researchDetail(result)?.limited === false)).toBe(true);
    expect(calls).toBe(9);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("planned research exposes adaptive recovery strategy failures", async () => {
  const research = createForemanResearchGateway({
    lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
    adaptiveRetryDelayMs: 0,
    adaptiveRetryTimeoutMs: 20,
    fetcher: async () => { throw new Error("socket closed"); },
    browser: {
      open: async () => { throw new Error("browser unavailable"); },
      observe: async () => ({}), step: async () => ({}), close: async () => ({ closed: true }),
    },
  });
  const mailbox = openForemanMailbox({
    inboxId: "research-recovery-detail",
    systems: new Set(["fixture"]),
    projectSystem: () => undefined,
    canWrite: () => false,
    research,
  }, async () => { throw new Error("research test must not dispatch business HTTP"); });
  try {
    const result = await request("research.fetch", { url: "https://example.com/page" }, { ctl: mailbox.root, timeoutMs: 5000 });
    expect(result).toMatchObject({ ok: false, error: {
      code: "FOREMAN_RESEARCH_FAILED",
      detail: { research: { failureClass: "transient", detail: { recovery: {
        attempted: ["direct-retry", "browser"],
        failures: { "direct-retry": "socket closed", browser: "browser unavailable" },
      } } } },
    } });
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("planned research stops repeating a non-retryable browser argument failure", async () => {
  let calls = 0;
  const mailbox = openForemanMailbox({
    inboxId: "research-account-required", systems: new Set(), projectSystem: () => undefined,
    research: { execute: async () => { calls++; throw new FactoryError("BROWSER_ACCOUNT_REQUIRED", "请使用匿名 profile 或明确指定 accountId", { accounts: [{ id: "writer", name: "Writer" }] }); } },
  }, async () => { throw new Error("research test must not dispatch business HTTP"); });
  try {
    const query = () => request("research.browser.open", { url: "https://example.com" }, { ctl: mailbox.root, timeoutMs: 5000 });
    const first = await query();
    const second = await query();
    expect(first).toMatchObject({ ok: false, error: { code: "BROWSER_ACCOUNT_REQUIRED", detail: { research: {
      retryable: false, nextAction: "修正研究请求后继续",
    } } } });
    expect(second).toMatchObject({ ok: first.ok, result: first.result, error: first.error });
    expect(calls).toBe(1);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("planned research reports source failures without exhausting the whole turn", async () => {
  const codes = ["RESEARCH_HTTP_ERROR", "RESEARCH_PRIVATE_ADDRESS"] as const;
  for (const [index, code] of codes.entries()) {
    const mailbox = openForemanMailbox({
      inboxId: `research-source-${index}`,
      systems: new Set(["fixture"]),
      projectSystem: () => undefined,
      canWrite: () => false,
      research: { execute: async () => { throw new ForemanResearchError(code, "source unavailable"); } },
    }, async () => { throw new Error("research test must not dispatch business HTTP"); });
    try {
      const result = await request("research.fetch", { url: "https://example.com" }, { ctl: mailbox.root, timeoutMs: 5000 });
      expect(result).toMatchObject({ ok: false, error: { code, detail: { research: {
        sourceUnavailable: true, limited: false, retryable: false,
        fallbackPath: code === "RESEARCH_PRIVATE_ADDRESS" ? ["stop-source"] : ["research-browser", "alternate-source"],
      } } } });
    } finally { await mailbox.stop(); mailbox.remove(); }
  }
});

test("NewsNow 403 keeps source evidence while the plan can continue", async () => {
  const source = "https://newsnow.busiyi.world/";
  const mailbox = openForemanMailbox({
    inboxId: "research-newsnow",
    systems: new Set(["fixture"]),
    projectSystem: () => undefined,
    canWrite: () => false,
    research: { execute: async () => { throw new ForemanResearchError("RESEARCH_HTTP_ERROR", "研究请求返回 HTTP 403", source); } },
  }, async () => { throw new Error("research test must not dispatch business HTTP"); });
  try {
    const result = await request("research.fetch", { url: source }, { ctl: mailbox.root, timeoutMs: 5000 });
    expect(result).toMatchObject({ ok: false, error: {
      code: "RESEARCH_HTTP_ERROR",
      detail: { research: {
        source,
        status: 403,
        errorCode: "RESEARCH_HTTP_ERROR",
        sourceUnavailable: true,
        fallbackPath: ["research-browser", "alternate-source"],
      } },
    } });
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("an automatic fault turn cannot start an unrelated business run", async () => {
  const mailbox = openForemanMailbox({ inboxId: "fault", systems: new Set(["factory"]), projectSystem: () => undefined,
    canWrite: () => true, handlingRunFault: true }, async () => { throw new Error("unrelated run dispatched"); });
  try {
    const result = await request("business.run", { systemId: "factory" }, { ctl: mailbox.root, timeoutMs: 5000 });
    expect(result).toMatchObject({ ok: false, error: { code: "FAULT_VERIFICATION_REQUIRED" } });
    expect(mailbox.operationCount).toBe(0);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("the sync HTTP, async HTTP and local CLI expose the same management contract", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-management-catalog-"));
  const sync = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
  const asyncApp = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const op = "business.run.retry";
    const endpoint = `http://localhost/api/web/management/capabilities?op=${op}`;
    const expected = managementCapabilityDocument({ op });
    for (const app of [sync, asyncApp]) expect(await (await app.fetch(new Request(endpoint))).json()).toEqual(expected);
    const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "../src/cli.ts"), "management", "help", op], { stdout: "pipe" });
    const [result, exit] = await Promise.all([new Response(child.stdout).json(), child.exited]);
    expect(exit).toBe(0);
    expect(result).toEqual(expected);
  } finally { await Promise.all([asyncApp.shutdown(), sync.shutdown()]); rmSync(root, { recursive: true, force: true }); }
});
