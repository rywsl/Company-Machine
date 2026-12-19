import { expect, test } from "bun:test";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserMailboxInbox, foremanMailboxBindingScope, foremanMailboxOperation, foremanMailboxResourceScope,
  foremanMailboxRunSystems, foremanMailboxRunVerification, foremanMailboxPromptLocale, openForemanMailbox,
} from "../src/foreman-mailbox";
import { businessResourceRoutes, businessResourceSignal } from "../src/business-resource-grants";
import { platformPromptFiles } from "../src/platform-contract";
import { SqliteStore } from "../src/db";
import { RunRebuildError, rebuildRejection } from "../src/operator-run-rebuild";
import { operatorLoginSignal } from "../src/operator-browser-login";
import { createUnitRunOwner } from "../src/unit-run-owner";
import { createForemanResearchGateway, ForemanResearchError } from "../src/foreman-research";
import { request } from "../src/legacy/factoryctl";
import { machineDevelopmentOperations, isMachineDevelopmentRead } from "../src/machine-development";
import { managementCapabilities, managementCapabilityDocument } from "../src/management-capabilities";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";
import { productionArgumentError } from "../src/production-arguments";
import { resourceArgumentError, resourceResponseError } from "../src/resource-arguments";
import { promptText } from "../src/prompt-catalog";
import { prompts, PromptLibrary } from "../src/prompt-library";
import { promptResources } from "../src/prompt-resources";
import { locales } from "../../shared/locales";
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
  for (const field of ["tools","usesPostgres"]) expect(managementCapabilities.get("business.machine.publish")?.parameters.optional).toContain(field);
});

test("management help localizes descriptions and examples without changing tool contracts", () => {
  const available = (entry: { effect: string }) => entry.effect === "read";
  const zh = managementCapabilityDocument({}, available, "zh-CN");
  const en = managementCapabilityDocument({}, available, "en-US");
  const contract = (doc: typeof zh) => JSON.stringify(doc, (key, value) =>
    typeof value === "string" && ["description", "name", "accountName", "purpose", "summary"].includes(key) ? "<localized>" : value);
  expect(contract(zh)).toBe(contract(en));
  for (const doc of [zh, en]) {
    expect(doc.items.find(({ op }) => op === "business.unit.declare")).toMatchObject({
      parameterSchema: { properties: { automation: { properties: {
        preferredMode: { enum: ["agent", "script", "program", "hybrid"] },
        agentOnlyReason: { type: "string" },
      } } } },
    });
  }
  expect(JSON.stringify(en)).not.toMatch(/\p{Script=Han}/u);
  for (const item of zh.items) {
    if (item.description) expect(item.description).toMatch(/\p{Script=Han}/u);
  }
  expect(en.items.find(({ op }) => op === "browser.authorization.start")).toMatchObject({
    parameterSchema: { properties: { match: { properties: { origin: { description: "Official HTTPS URL" } } } } },
    examples: [{ accountName: "Business account" }],
  });
});

test("Foreman resource guidance maps catalog IDs to binding and research parameters in both languages", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const response = await businessResourceRoutes(new Request("https://example.invalid/api/v1/factory/resources"), {
      store, browserAccounts: () => [{ id: "registered-7", name: "Display name" }],
      readSecret: async () => undefined, dispatch: () => {},
    });
    const catalog = await response.json();
    expect(catalog.items[0]).toMatchObject({ id: "registered-7", kind: "browser_account" });
    expect(catalog.items[0]).not.toHaveProperty("resourceId");
  } finally { store.close(); }
  for (const locale of ["en-US", "zh-CN"] as const) {
    const files = platformPromptFiles("foreman", locale);
    for (const [op, topic, field] of [
      ["business.resource.resolve", "business", "resourceId"],
      ["research.browser.open", "research", "accountId"],
    ]) {
      const help = managementCapabilityDocument({ op }, undefined, locale).items[0];
      for (const guide of [help.description, files["contract/foreman/" + topic + ".md"]]) {
        expect(guide).toContain("items[].id");
        expect(guide).toContain(field);
      }
    }
  }
});

test("management help and examples use all nine prompt locales without changing operation arguments", () => {
  const native = [...prompts.records.values()].filter(record => ["tool-help", "example"].includes(record.metadata.category));
  expect(native.length).toBeGreaterThanOrEqual(28);
  const contract = (document: ReturnType<typeof managementCapabilityDocument>) => JSON.stringify(document, (key, value) =>
    typeof value === "string" && ["description", "name", "accountName", "purpose", "summary"].includes(key) ? "<localized>" : value);
  const stable = contract(managementCapabilityDocument({}, undefined, "en-US"));
  const seen = new Set<string>();
  for (const locale of locales) {
    const doc = managementCapabilityDocument({}, undefined, locale);
    const serialized = JSON.stringify(doc);
    expect(contract(doc)).toBe(stable);
    for (const record of native) {
      expect(record.content[locale]).toBeTruthy();
      expect(serialized).toContain(JSON.stringify(record.content[locale]));
    }
    const description = (op: string) => doc.items.find(item => item.op === op)!.description!;
    seen.add(description("machine.dev.request"));
    for (const term of ["scope.port", "65535", "/orders", "onManagementPort=false", "onSharedPort=false", "machine.dev.decide"]) {
      expect(description("machine.dev.request")).toContain(term);
    }
    expect(description("business.architecture.validate")).toContain("total >= 100");
    expect(description("operator.signal")).toContain("options[{value,label}]");
    expect(description("business.resource.resolve")).toContain("items[].id");
    expect(description("business.artifact.record")).toContain("artifact://captured/1");
    expect(description("business.material.register")).toContain("material://source/1");
  }
  expect(seen.size).toBe(locales.length);
  const custom = new PromptLibrary(promptResources);
  const op = "business.operator.ensure";
  const original = managementCapabilityDocument({ op }, undefined, "ja-JP");
  custom.get("management." + op).content["ja-JP"] = "独立した評価用の説明";
  expect(managementCapabilityDocument({ op }, undefined, "ja-JP", custom).items[0].description).toBe("独立した評価用の説明");
  expect(managementCapabilityDocument({ op }, undefined, "ja-JP")).toEqual(original);
  const result = Bun.spawnSync([process.execPath, "--no-env-file", join(import.meta.dir, "../src/cli.ts"), "management", "help", op],
    { env: { ...process.env, MAO_LOCALE: "ja_JP.UTF-8" }, stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual(original);
});

test("management help and static argument diagnostics follow the active prompt locale at request time", () => {
  try {
    for (const promptLocale of ["en-US", "zh-CN"] as const) {
      const english = promptLocale === "en-US";
      setActivePlatformSettingsOverride({ promptLocale, uiLocale: english ? "zh-CN" : "en-US" });
      const help = managementCapabilityDocument({ op: "business.operator.ensure" }).items[0];
      const error = productionArgumentError("business.operator.ensure", { name: "untouched" });
      expect(error?.fields).toEqual(["systemId", "stageKey"]);
      expect(error?.example).toEqual(help.examples?.[0]);
      expect(error?.example).toMatchObject({ name: english ? "Review" : "复核" });
      const op = "browser.authorization.start";
      const invalid = resourceArgumentError(op, { mode: "qr" });
      const denied = resourceResponseError(op, "RESOURCE_SIGNAL_UNAVAILABLE");
      expect(invalid?.message).toContain("mode=web");
      expect(denied?.detail.help.args.op).toBe(op);
      for (const text of [help.description, error?.message, error?.format, invalid?.message, denied?.message]) {
        expect(text).toBeTruthy();
        expect(/\p{Script=Han}/u.test(text!)).toBe(!english);
      }
    }
  } finally { setActivePlatformSettingsOverride({}); }
});

const rebuildOperation = "business.run.rebuild";
const originalAttempt = { systemId: "factory", runId: "original", unitRunId: "unit-run", attempt: 2 };
const rebuildScope = {
  inboxId: "turn", systems: new Set(["factory", "unrelated"]), projectId: "project", foremanProfileId: "profile",
  projectSystem: () => "factory", ownsClaim: () => true, canWrite: () => true,
};

test("an active Foreman mailbox retains its prompt locale for argument, resource and rebuild diagnostics", async () => {
  for (const promptLocale of ["zh-CN", "en-US"] as const) {
    const other = promptLocale === "zh-CN" ? "en-US" : "zh-CN";
    const mailbox = openForemanMailbox({ ...rebuildScope, promptLocale, handlingRunFault: true }, async req => {
      expect(foremanMailboxPromptLocale(req)).toBe(promptLocale);
      if (foremanMailboxOperation(req) === rebuildOperation) {
        const { code, message } = rebuildRejection(new RunRebuildError("UNSAFE"), foremanMailboxPromptLocale(req));
        return Response.json({ code, message }, { status: 409 });
      }
      return Response.json({ code: "RESOURCE_SIGNAL_UNAVAILABLE" }, { status: 409 });
    });
    try {
      setActivePlatformSettingsOverride({ promptLocale: other, uiLocale: other });
      const ask = (op: string, args: Record<string, unknown>) =>
        request(op, args, { ctl: mailbox.root, timeoutMs: 3000, pollIntervalMs: 5 });
      const errors = await Promise.all([
        ask("business.operator.ensure", {}),
        ask("browser.authorization.start", { mode: "qr" }),
        ask("business.resource.resolve", { signalId: "pending", kind: "machine", resourceId: "m1", name: "MACHINE" }),
        ask(rebuildOperation, originalAttempt),
      ]);
      expect(errors.map(row => row.error?.code)).toEqual([
        "BUSINESS_OPERATOR_SCHEMA_INVALID", "BROWSER_AUTHORIZATION_INVALID", "RESOURCE_SIGNAL_UNAVAILABLE", "RUN_REBUILD_UNSAFE",
      ]);
      for (const row of errors) {
        expect(row.error?.message).toBeTruthy();
        expect(/\p{Script=Han}/u.test(row.error!.message)).toBe(promptLocale === "zh-CN");
      }
      for (const reason of ["REQUIRED", "UNAVAILABLE", "UNCHANGED", "UNSAFE", "INCOMPATIBLE", "INPUT_INVALID"] as const) {
        const error = rebuildRejection(new RunRebuildError(reason), promptLocale);
        expect(error.code).toBe("RUN_REBUILD_" + reason);
        expect(/\p{Script=Han}/u.test(error.message)).toBe(promptLocale === "zh-CN");
      }
    } finally {
      setActivePlatformSettingsOverride({});
      await mailbox.stop();
      mailbox.remove();
    }
  }
});

test("run rebuild requires an active writable fault or resource turn and immutable original attempt", async () => {
  let calls = 0;
  const unexpected = async () => { calls++; return new Response(null, { status: 400 }); };
  await Promise.all([
    {}, { ownsClaim: undefined, handlingRunFault: true }, { handlingRunFault: true, readOnly: true },
    { handlingRunFault: true, configurationTargetIds: new Set(["unit"]) },
    { handlingResourceRequest: true, canWrite: () => false }, { handlingRunFault: true, ownsClaim: () => false },
  ].map(async restrictions => {
    const mailbox = openForemanMailbox({ ...rebuildScope, ...restrictions }, unexpected);
    try {
      const options = { ctl: mailbox.root, timeoutMs: 3000, pollIntervalMs: 5 };
      const help = await request("management.help", { op: rebuildOperation }, options);
      if (restrictions.ownsClaim?.() === false) expect(help.error?.code).toBe("FOREMAN_CLAIM_LOST");
      else expect(help).toMatchObject({ result: { items: [{ available: false }] } });
      expect((await request(rebuildOperation, originalAttempt, options)).ok).toBe(false);
    } finally { await mailbox.stop(); mailbox.remove(); }
  }));
  const mailbox = openForemanMailbox({ ...rebuildScope, handlingResourceRequest: true }, unexpected);
  try {
    const options = { ctl: mailbox.root, timeoutMs: 3000, pollIntervalMs: 5 };
    expect(await request("management.help", { op: "business.run" }, options)).toMatchObject({ result: { items: [{ available: false }] } });
    expect(await request("business.run", { systemId: "factory" }, options)).toMatchObject({ error: { code: "RESOURCE_RUN_SCOPE_REQUIRED" } });
    await Promise.all([{ systemId: "unrelated" }, { attempt: 0 }, { attempt: "2" }, { attempt: 1.5 }, { runId: "../other" },
      { unitRunId: "" }, { parameters: {} }, { inputs: [] }, { bypass: true }, { inboxId: "another" }].map(async override => {
      expect(await request(rebuildOperation, { ...originalAttempt, ...override }, options)).toMatchObject({ error: { code: "FOREMAN_OPERATION_INVALID" } });
    }));
    expect(calls).toBe(0);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("run rebuild preserves scope and errors and closes the turn only after a committed linked receipt", async () => {
  for (const idempotent of [false, true]) {
    let closed = 0, calls = 0;
    const receipt = { id: "replacement", status: "queued", graphReleaseId: "release", idempotent,
      sourceRunId: "original", sourceUnitRunId: "unit-run", sourceAttempt: 2 };
    const mailbox = openForemanMailbox({
      ...rebuildScope, handlingResourceRequest: !idempotent, handlingRunFault: idempotent, onFaultRetryAccepted: () => { closed++; },
      mutate: async ({ id }, apply) => {
        const response = await apply({ fetchBusiness });
        if (response.ok && calls === 3) return { id, ok: false, result: null, error: { code: "FOREMAN_CLAIM_LOST", message: "commit refused" } };
        return response;
      },
    }, fetchBusiness);
    async function fetchBusiness(req: Request) {
      expect(foremanMailboxOperation(req)).toBe(rebuildOperation);
      expect(foremanMailboxRunVerification(req)).toEqual({ inboxId: "turn", runId: "original", unitRunId: "unit-run", attempt: 2 });
      expect(foremanMailboxRunSystems(req)).toEqual(new Set<string>());
      expect(foremanMailboxBindingScope(req)).toEqual({ inboxId: "turn", projectId: "project", foremanProfileId: "profile" });
      expect(new URL(req.url).pathname).toBe("/api/v1/business-systems/factory/runs/original/rebuild");
      expect(req.method).toBe("POST");
      expect(await req.text()).toBe("");
      calls++;
      if (calls === 1) return Response.json({ code: "RUN_REBUILD_UNSAFE", message: "unsafe replay", field: "attempt" }, { status: 409 });
      if (calls === 2) return Response.json({ ...receipt, sourceAttempt: 1 });
      return Response.json({ ...receipt, internal: "hidden" }, { status: 202 });
    }
    try {
      const options = { ctl: mailbox.root, timeoutMs: 3000, pollIntervalMs: 5 };
      const rebuild = () => request(rebuildOperation, originalAttempt, options);
      expect(await request("management.help", { op: rebuildOperation }, options)).toMatchObject({ result: { items: [{
        available: true, parameters: { required: Object.keys(originalAttempt), optional: [] },
        parameterSchema: { properties: { attempt: { type: "integer", minimum: 1 } } },
      }] } });
      expect(await rebuild()).toMatchObject({ error: { code: "RUN_REBUILD_UNSAFE", message: "unsafe replay", detail: { field: "attempt" } } });
      expect(await rebuild()).toMatchObject({ error: { code: "RUN_REBUILD_RECEIPT_INVALID" } });
      expect(await rebuild()).toMatchObject({ error: { code: "FOREMAN_CLAIM_LOST" } });
      expect(closed).toBe(0);
      expect(mailbox.rebuildAccepted).toBeUndefined();
      expect((await rebuild()).result).toEqual(receipt);
      expect(await request("business.run.show", originalAttempt, options)).toMatchObject({ error: { code: "FOREMAN_REBUILD_ACCEPTED" } });
      expect(mailbox.rebuildAccepted).toEqual(receipt);
      expect(mailbox.faultRetryAccepted).toBe(false);
      expect(closed).toBe(1);
      expect(calls).toBe(4);
    } finally { await mailbox.stop(); mailbox.remove(); }
  }
});

test("resource help and mailbox preflight agree on QR login and conditional resource fields", async () => {
  const mailbox = openForemanMailbox({ inboxId: "login", systems: new Set(["factory"]), projectSystem: () => "factory", canWrite: () => true },
    async () => { throw Error("invalid fields must not reach business HTTP"); });
  try {
    const ask = (op: string, args: Record<string,unknown>) => request(op, args, { ctl: mailbox.root, timeoutMs: 5000 });
    const start = "browser.authorization.start";
    const resolve = "business.resource.resolve";
    const base = { projectId: "project", signalId: "signal", accountId: "account", name: "SITE_LOGIN" };
    const help = (op: string) => ask("management.help", { op });
    expect(await help(start)).toMatchObject({ result: { items: [{
      parameters: { required: ["projectId", "signalId", "name", "accountId", "mode"] },
      parameterSchema: { properties: { mode: { enum: ["web", "pkce", "device"] } },
        oneOf: [{ properties: { mode: { const: "web" } }, required: ["entry"] },
          ...["pkce","device"].map(mode => ({ properties: { mode: { const: mode } }, required: ["clientId","authorizeUrl","tokenUrl"] }))] },
      examples: [{ mode: "web", accountName: "业务账号", entry: "https://example.com/login" }],
    }] } });
    const modes = [undefined, "qr", "qrcode", "qr_code", "manual", "website", "website_login"];
    for (const receipt of await Promise.all(modes.map(mode => ask(start, { ...base, mode, entry: "https://example.com/?code=private-value" })))) {
      expect(receipt).toMatchObject({ ok: false, error: { code: "BROWSER_AUTHORIZATION_INVALID",
        detail: { fields: ["mode"], allowed: ["web", "pkce", "device"] } } });
      expect(receipt.error?.message).toContain("mode=web");
      expect(JSON.stringify(receipt)).not.toContain("private-value");
    }
    expect(await ask(start, { ...base, mode: "web", name: undefined })).toMatchObject({ error: { detail: { fields: ["name", "entry"] } } });
    for (const mode of ["pkce","device"]) expect(await ask(start, { ...base, mode })).toMatchObject({
      error: { detail: { fields: ["clientId","authorizeUrl","tokenUrl"] } },
    });
    for (const op of [resolve, "external.resource.resolve"]) {
      expect(await help(op)).toMatchObject({ result: { items: [{ parameterSchema: { oneOf: [
        ...["browser_account","machine","secret"].map(kind => ({ properties: { kind: { const: kind } }, required: ["resourceId"] })),
        { properties: { kind: { const: "request_human" } }, required: [] },
      ] } }] } });
      const invalid = await ask(op, { signalId: "signal", name: "业务显示名", kind: "browser_account" });
      expect(invalid).toMatchObject({ ok: false, error: { code: "RESOURCE_REQUEST_INVALID", detail: { fields: ["name","resourceId"] } } });
      expect(invalid.error?.message).toContain(start);
    }
    expect(mailbox.operationCount).toBe(0);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("a Foreman can issue a browser card only for its own pending resource request", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-login-contract-"));
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
  const { store } = app;
  const system = store.createBusinessSystem({name:"Login fixture"});
  const project = store.createIntake({ name:"Login", business_system_id:system.id, skip_default_units:true });
  const unit = store.createBusinessUnit({ id:"login-operator", businessSystemId:system.id, projectId:project.id,
    kind:"operator", name:"Operator", status:"ready", metadata:{} });
  const run = store.createBusinessRun(system.id,"manual",{},[],false)!;
  const owner = createUnitRunOwner();
  const attempt = store.claimUnitRun(run.id,unit.id,"legacy-login",owner)!;
  const name = "SITE_LOGIN";
  const pending = store.waitForOperatorPermission({ ...businessResourceSignal(unit,attempt,new Map([[name,"Login"]])), dedupeKey:"login" },[],owner.token)!;
  store.db.query("UPDATE foreman_outbox SET status='claimed' WHERE id=?").run(pending.envelope.id);
  const open = (inboxId: string) => openForemanMailbox({ inboxId, systems: new Set([system.id]), projectId:project.id,
    projectSystem: () => system.id, canWrite: () => true }, req => {
    const scope = foremanMailboxResourceScope(req);
    if (scope) return businessResourceRoutes(req, { store, ...scope, readSecret: async () => undefined, dispatch: () => {} });
    return app.browserWorkbench.handle(req, { admin:false, mailbox:true, inboxId:browserMailboxInbox(req), canProject: id => id === project.id });
  });
  const original = open(pending.envelope.id);
  const other = open("other");
  try {
    const start = "browser.authorization.start";
    const args = { projectId:project.id, signalId:pending.signal.id, name, accountId:"login-site", accountName:"业务账号", mode:"web", entry:"https://example.com/login" };
    const send = (changes: Record<string,unknown> = {}, ctl = original.root) => request(start, { ...args,...changes }, { ctl, timeoutMs:5000 });
    expect(await send({},other.root)).toMatchObject({ error: { code:"RESOURCE_SIGNAL_UNAVAILABLE", detail:{field:"signalId"} } });
    expect(await send({name:"OTHER"})).toMatchObject({ error: { code:"RESOURCE_NAME_INVALID", detail:{field:"name"} } });
    expect(await send({accountName:undefined})).toMatchObject({ error: { code:"BROWSER_ACCOUNT_NAME_REQUIRED", detail:{field:"accountName"} } });
    const rejected = await send({entry:"http://example.com/?code=private-value"});
    expect(rejected.ok).toBe(false);
    expect(JSON.stringify(rejected)).not.toContain("private-value");
    expect(await request("business.resource.resolve", {signalId:args.signalId, name, kind:"browser_account",resourceId:args.accountId},
      {ctl:original.root, timeoutMs:5000})).toMatchObject({ error: { code:"RESOURCE_ACCOUNT_UNAVAILABLE", detail:{field:"resourceId"} } });
    const cards = () => store.db.query("SELECT id, status FROM human_action_cards WHERE kind='browser_authorization'").all();
    expect(cards()).toEqual([]);
    const issued = await send();
    expect(issued.ok).toBe(true);
    expect((issued.result as {id:string}).id).toMatch(/^login-/);
    expect(typeof (issued.result as {cardId:string}).cardId).toBe("string");
    expect(await send({accountName:undefined})).toMatchObject({ok:true,result:issued.result});
    expect(cards()).toEqual([{id:(issued.result as {cardId:string}).cardId,status:"open"}]);

    const directRun = store.createBusinessRun(system.id,"manual",{},[],false)!;
    const directOwner = createUnitRunOwner();
    const directAttempt = store.claimUnitRun(directRun.id,unit.id,"direct-login",directOwner)!;
    const direct = store.waitForOperatorPermission(operatorLoginSignal(unit,directAttempt,{
      name,entry:args.entry,purpose:"Read results",machineId:"publish-machine",
    }),[],directOwner.token)!;
    const created = direct.events.find(event => event.type === "human-action.created")!;
    expect(created.data).toMatchObject({kind:"browser_authorization"});
    const directMailbox = open(direct.envelope.id);
    try {
      const auth = app.browserWorkbench.auth;
      const watch = auth.startWatching.bind(auth);
      let wakes = 0;
      auth.startWatching = () => { wakes++; watch(); };
      app.browserWorkbench.onBusinessEvent(created);
      expect(wakes).toBe(1);
      expect(await send({ signalId:direct.signal.id,accountId:"another-account" },directMailbox.root)).toMatchObject({
        error:{code:"BROWSER_AUTHORIZATION_ALREADY_REQUESTED"},
      });
      expect(cards()).toHaveLength(2);
    } finally { await directMailbox.stop(); directMailbox.remove(); }
  } finally {
    for (const mailbox of [original,other]) { await mailbox.stop(); mailbox.remove(); }
    await app.shutdown();
    rmSync(root,{recursive:true,force:true});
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
    expect(await query("browser.authorization.start", {})).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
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
