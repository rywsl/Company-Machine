import { expect, test } from "bun:test";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { request } from "../src/legacy/factoryctl";
import { machineDevelopmentOperations, isMachineDevelopmentRead } from "../src/machine-development";
import { managementCapabilities, managementCapabilityDocument } from "../src/management-capabilities";
import { promptText } from "../src/prompt-catalog";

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
  }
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
