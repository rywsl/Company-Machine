// @external-acceptance-file
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { BrowserAuthorizations, loginSpec, type LoginSpec } from "../src/browser-authorization";
import { BrowserCardActions } from "../src/browser-card-actions";
import { BrowserWorkbench } from "../src/browser-workbench";
import { businessResourceSignal, completeBrowserResource, recoverBusinessResourceWaits } from "../src/business-resource-grants";
import { WorkbenchSockets, type ViewerSocket } from "../src/browser-socket";
import { SqliteStore } from "../src/db";
import { FakeClock } from "../src/legacy/foundation";
import type { BrowserCondition, BrowserTab } from "../src/managed-browser";
import { ManagedBrowser } from "../src/managed-browser";
import type { ChromeDialogType } from "../src/chrome-session";
import type { SecretProvider } from "../src/providers";
import { createApp } from "../src/server";
import { createUnitRunOwner } from "../src/unit-run-owner";
import { operatorLoginSignal } from "../src/operator-browser-login";
import { BrowserMachineRuntime } from "../src/browser-machine";
import { openOperatorMailbox } from "../src/platform-contract";
import { browserMailboxInbox, openForemanMailbox } from "../src/foreman-mailbox";
import { request as mailboxRequest } from "../src/legacy/factoryctl";

const origin = "http://127.0.0.1:36170";
const callback = origin + "/api/v1/browser/oauth/callback";
const account = "warehouse-account";
const token = "fixture-access-token-3f1655";
const authCode = "fixture-once-code-138f55";

test("an Agent's semantic card binds observed controls to one document and a single click", async () => {
  const store=new SqliteStore(":memory:",":memory:");
  let documentId="first", clicks=0;
  const chrome={
    claim:async()=>({token:"lease"}),release:()=>true,
    perform:async(_a:string,_t:string,_token:string,action:{activate?:boolean; documentId?:string; control:{name:string}})=>{
      if (action.documentId && action.documentId!==documentId) throw Error("page changed");
      if(action.activate) clicks++;
      return {matches:action.control.name==="选择登录方式",documentId};
    }
  } as unknown as ManagedBrowser;
  const actions=new BrowserCardActions(store,chrome,()=>{});
  const target={account:"one",tab:"bound",origins:["https://service.example"]};
  const controls=[{id:"mode",name:"选择登录方式",role:"tab",selector:"#mode"}];
  try {
    const first=await actions.present("ticket",target,controls);
    expect(await actions.publicState("ticket","another")).toEqual({});
    expect((await actions.publicState("ticket","bound")).actions).toEqual([{id:"mode",label:"选择登录方式"}]);
    const input={actionId:"mode",revision:first.revision};
    const clicksRequested=await Promise.allSettled([actions.act("ticket",target,input,async()=>true),actions.act("ticket",target,input,async()=>true)]);
    expect(clicksRequested.filter(result=>result.status==="fulfilled")).toHaveLength(1); expect(clicks).toBe(1);
    expect(await actions.receipt("ticket")).toMatchObject({status:"clicked",actionId:"mode"});
    const second=await actions.present("ticket",target,controls);
    documentId="new";
    await expect(actions.act("ticket",target,{actionId:"mode",revision:second.revision},async()=>true)).rejects.toThrow();
    expect(clicks).toBe(1);
    expect(await actions.receipt("ticket")).toMatchObject({status:"needs_observation"});
    await expect(actions.present("ticket",target,[{id:"unknown",name:"不存在"}])).rejects.toThrow();
  } finally {store.close();}
});

function fixture(send?: typeof fetch) {
  const store = new SqliteStore(":memory:", ":memory:");
  const project = store.createIntake({ name: "Browser login fixture", skip_default_units: true });
  const privateValues = new Map<string, string>();
  const vault: SecretProvider = {
    kind: "local", status: () => ({ kind: "local", available: true, mode: "local" }),
    async put(ref, value) { privateValues.set(ref, value); },
    async get(ref) { return privateValues.get(ref); },
    async has(ref) { return privateValues.has(ref); },
    async delete(ref) { return privateValues.delete(ref); },
  };
  const tabs = new Map<string, BrowserTab & { accountText?: string; hiddenMarker?: boolean }>();
  const dialogs = new Map<string, ChromeDialogType>();
  const native: Array<{ accountId: string; handoffId: string; tabId?: string }> = [];
  const closedTabs: string[] = [];
  const openTab = async (_: string, url: string, id: string, existingOnly = false) => {
    const existing = tabs.get(id);
    if (existing) return existing;
    if (existingOnly) throw Error("Closed tab");
    const tab = { id, url, title: "Authorization" };
    tabs.set(id, tab);
    return tab;
  };
  const profiles = new Set<string>([account]);
  const chrome = {
    status: () => ({ enabled: true, state: "ready" }),
    hasAccount(id:string) { return profiles.has(id); },
    createAccount(input:{id:string}) { profiles.add(input.id); },
    subscribe: () => () => {},
    async close() {},
    openTab,
    async openAuthorizationEntry(accountId: string, url: string, id: string) {
      return openTab(accountId, url, id);
    },
    async openAuthorizationVerification(_: string, url: string, id: string, openerId: string, current: () => Promise<boolean>) {
      if (!await current()) throw Error("Authorization ended");
      const existing = tabs.get(id);
      if (existing) return existing;
      const tab = { id, url, openerId, title: "Verification" };
      tabs.set(id,tab);
      return tab;
    },
    async tabs() { return [...tabs.values()]; },
    async closeAuthorizationTabs(_: string, root: string) {
      const related = new Set([root]);
      for (const tab of tabs.values()) if (tab.openerId && related.has(tab.openerId)) related.add(tab.id);
      for (const id of [...tabs.keys()].reverse()) {
        if (!related.has(id)) continue;
        closedTabs.push(id);
        tabs.delete(id);
        dialogs.delete(id);
      }
    },
    async canFocusAuthorization(_: string, tabId: string) { return tabs.has(tabId); },
    hasNativeDesktop() { return true; },
    async watchAuthorizationDialog(_: string, tabId: string) { return dialogs.get(tabId); },
    async focusAuthorization(accountId: string, tabId: string, handoffId: string, entry?: { url: string }) {
      const reopened = !tabs.has(tabId) && entry !== undefined;
      if (reopened) await openTab(accountId, entry.url, tabId);
      native.push({ accountId, tabId, handoffId });
      return reopened;
    },
    returnAuthorization(accountId: string, handoffId: string) {
      native.push({ accountId, handoffId });
    },
    async observe(_: string, id: string, condition?: BrowserCondition) {
      const tab = tabs.get(id);
      if (!tab) throw new Error("Closed tab");
      const current = new URL(tab.url);
      return { ...tab, matches: !!condition && current.origin === condition.origin && current.pathname === condition.pathPrefix
        && condition.selector === "#account" && !!tab.accountText && !tab.hiddenMarker && (condition.text === undefined || tab.accountText === condition.text) };
    },
  } as unknown as ManagedBrowser;
  const applied: Array<{ signalId: string; secretId?: string }> = [];
  const create = () => new BrowserAuthorizations(store, chrome, vault, async (spec, secretId) => {
    applied.push({ signalId: spec.signalId, secretId });
  }, { localTest: true, send });
  const base = { projectId: project.id, accountId: account, signalId: "operator-signal", name: "WAREHOUSE_TOKEN" };
  return { store, vault, tabs, dialogs, create, applied, base, native, chrome, closedTabs };
}

async function until(service: BrowserAuthorizations, id: string, status: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await service.find(id))?.status === status) return;
    await service.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  expect((await service.find(id))?.status).toBe(status);
}

test("web authorization releases login observers on verification, cancellation, rejection and shutdown", async () => {
  for (const ending of ["verified", "cancelled", "rejected", "closed"] as const) {
    const f = fixture(), auth = f.create(), signals = new Set<AbortSignal>();
    f.chrome.watchLogin = async (_, __, ___, signal) => { if (signal) signals.add(signal); };
    try {
      const spec = loginSpec({ ...f.base, mode: "web", entry: origin + "/login",
        match: { origin, pathPrefix: "/account", selector: "#account" } }, callback, true);
      const ticket = await auth.start(spec);
      await until(auth, ticket.id, "pending");
      f.tabs.set(ticket.id, { id: ticket.id, url: origin + "/account", title: "Account" });
      await auth.tick();
      expect(signals.size).toBe(1);
      expect([...signals][0].aborted).toBe(false);
      if (ending === "verified") {
        f.tabs.get(ticket.id)!.accountText = "Account one";
        await auth.tick();
        expect(["verified", "finishing", "applied"]).toContain((await auth.find(ticket.id))?.status);
      } else if (ending === "cancelled") {
        expect(await auth.cancel(ticket.id, f.base.projectId, "admin")).toBe("cancelled");
      } else if (ending === "rejected") {
        f.store.db.query("UPDATE human_action_cards SET status='rejected' WHERE id=?").run(ticket.cardId);
        await auth.tick();
        expect((await auth.find(ticket.id))?.status).toBe("failed");
      } else await auth.close();
      expect([...signals].every(signal => signal.aborted)).toBe(true);
    } finally { await auth.close(); f.store.close(); }
  }
});

function provider(mode: "pkce" | "device", base: object): LoginSpec {
  return loginSpec({ ...base, mode, clientId: "local-public-client", authorizeUrl: origin + "/authorize", tokenUrl: origin + "/token", scope: "read" }, callback, true);
}

test("workbench cancellation is durable while the authorization tab is still opening", async () => {
  const f = fixture();
  const original = f.chrome.openTab.bind(f.chrome);
  let notifyOpening!: () => void;
  let finishOpening!: () => void;
  const opening = new Promise<void>(resolve => { notifyOpening = resolve; });
  const ready = new Promise<void>(resolve => { finishOpening = resolve; });
  f.chrome.openTab = async (...args) => { notifyOpening(); await ready; return original(...args); };
  f.tabs.set("other-session", {id:"other-session", url:origin+"/account", title:"Other session"});
  const workbench = new BrowserWorkbench(f.chrome,f.store,f.vault,() => {},{localTest:true});
  try {
    const ticket = await workbench.auth.start(provider("pkce",f.base));
    await opening;
    const resource = origin + "/api/v1/browser/authorizations/" + ticket.id;
    const access = {admin:true,mailbox:false,canProject:(id:string) => id === f.base.projectId};
    function cancel(body = {}, actor = access) {
      return workbench.handle(new Request(resource + "/cancel",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
      }),actor);
    }
    expect((await cancel({}, {...access,mailbox:true})).status).toBe(403);
    expect((await cancel({}, {...access,admin:false})).status).toBe(403);
    expect((await cancel({}, {...access,canProject:() => false})).status).toBe(403);
    expect((await cancel({tabId:"other-session"})).status).toBe(400);
    expect(await (await cancel()).json()).toEqual({status:"cancelled"});
    expect(f.store.listHumanActionCards().find(card => card.id === ticket.cardId)?.status).toBe("cancelled");
    expect(await (await workbench.handle(new Request(resource),access)).json()).toMatchObject({status:"cancelled",tabId:""});
    expect(f.closedTabs).toEqual([]);
    finishOpening();
    await workbench.auth.tick();
    await workbench.close();
    expect(f.closedTabs).toEqual([ticket.id]);
    expect([...f.tabs.keys()]).toEqual(["other-session"]);
    expect(await f.vault.has("vault://browser/auth/" + ticket.id)).toBe(false);
  } finally {
    finishOpening();
    await workbench.close();
    f.store.close();
  }
});

test("generic card cancellation uses the authorization lifecycle in both control planes", async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-cancel-authorization-"));
  const sync = createApp({dbPath:":memory:",legacyPath:":memory:",storageRoot:join(root,"sync"),dispatchWork:false});
  const async = createAsyncApp({root:join(root,"async"),env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"}});
  const input = {name:"Generic cancellation fixture",skip_default_units:true};
  try {
    const fixtures = [
      {app:sync,workbench:sync.browserWorkbench,project:sync.store.createIntake(input)},
      {app:async,workbench:await async.browserWorkbench,project:await (await async.store).createIntake(input)},
    ];
    for (const {app,workbench,project} of fixtures) {
      const ticket = await workbench.auth.start(provider("pkce",{projectId:project.id,accountId:account,signalId:"pending-signal",name:"CRM_OAUTH"}));
      const replay = await workbench.auth.start(provider("pkce",{projectId:project.id,accountId:account,signalId:"pending-signal",name:"CRM_OAUTH"}));
      expect(replay.cardId).toBe(ticket.cardId);
      const created = (await (await app.store).eventsAfter()).filter(event => event.type === "human-action.created");
      expect(created.map(event => event.data)).toEqual([{id:ticket.cardId,kind:"browser_authorization",status:"open",projectId:project.id}]);
      const result = await app.fetch(new Request(origin + "/api/v1/human-actions/" + ticket.cardId + "/cancel",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({by:"fixture-admin"}),
      }));
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({id:ticket.cardId,status:"cancelled",answeredBy:"fixture-admin"});
      expect(await workbench.auth.location(ticket.id)).toMatchObject({status:"cancelled",tabId:""});
    }
  } finally {
    await Promise.all([sync.shutdown(),async.shutdown()]);
    rmSync(root,{recursive:true,force:true});
  }
});

test("an ordinary browser request issues one scoped card and only its live attempt may resume after login", {timeout: 15000}, async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-browser-request-"));
  const app = createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"}});
  const asyncStore = await app.store;
  try {
    for (const sync of [true,false]) for (const scenario of ["normal","paused","stale","cancelled"] as const) {
      const f = fixture();
      const store = sync ? f.store : asyncStore;
      const dispatched: string[] = [];
      const make = () => new BrowserWorkbench(f.chrome,store,f.vault,id => dispatched.push(id));
      let workbench = make();
      try {
        const system = await store.createBusinessSystem({name:"Search"});
        const project = sync ? f.store.createIntake({business_system_id:system.id,name:"Search",skip_default_units:true})
          : await asyncStore.createProject({businessSystemId:system.id,name:"Search"});
        const unit = await store.createBusinessUnit({id:"search-"+scenario,businessSystemId:system.id,projectId:project.id,
          kind:"operator",name:"Search",status:"ready",metadata:{}});
        const run = sync ? f.store.createBusinessRun(system.id)! : await asyncStore.createBusinessRun({businessSystemId:system.id});
        const owner = createUnitRunOwner();
        const attempt = sync ? f.store.claimUnitRun(run.id,unit.id,"test",owner)! : (await asyncStore.claimUnitRun(run.id,unit.id,owner.token))!;
        const name = "LOGIN";
        const request = { ...businessResourceSignal(unit,attempt,new Map([[name,"Search"]])), kind:"resource_request" as const,
          source:sync ? "harness" as const : "script" as const,refs:["unrelated"],dedupeKey:attempt.id };
        const pending = sync ? f.store.waitForOperatorPermission(request,[],owner.token)!
          : await asyncStore.recordOperatorSignalAndWake(request,owner.token,"waiting-foreman-action");
        const id = String(pending.signal.id);
        const inbox = pending.envelope!.id;
        expect(await store.claimForemanMessage(inbox,"claim")).toBeDefined();
        const args = {signalId:id,projectId:project.id,name,accountId:account,mode:"web",entry:"https://service.example/login"};
        const start = (changes:Record<string,unknown>={}, inboxId=inbox) => workbench.handle(
          new Request(origin+"/api/v1/browser/authorizations",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...args,...changes})}),
          {admin:false,mailbox:true,inboxId,canProject:target=>target===project.id});
        const outside = await start({},"other");
        expect([outside.status,await outside.json()]).toMatchObject([403,{code:"RESOURCE_SIGNAL_UNAVAILABLE"}]);
        expect((await start({name:"unrelated"})).status).toBe(403);
        const issued = await start();
        expect(issued.status).toBe(201);
        const card = await issued.json() as {id:string;cardId:string};
        expect(card.id).toBe(id);
        expect(await (await start()).json()).toMatchObject({id,cardId:card.cardId});
        expect((await start({accountId:"other"})).status).toBe(409);
        expect(await store.db.query("SELECT id,business_system_id,project_id FROM human_action_cards WHERE source_ref=?").all(id))
          .toEqual([{id:card.cardId,business_system_id:system.id,project_id:project.id}]);
        if (sync) f.store.finishForemanTurn(inbox,{claimToken:"claim",businessStatus:"applied"});
        else await asyncStore.replyForemanMessage(inbox,"waiting",{},"claim","applied");
        expect(await store.getForemanMessage(inbox)).toMatchObject({businessReason:"browser-authorization"});
        expect((await start()).ok).toBe(false);
        if (scenario === "paused") await store.pauseBusinessRun(run.id);
        await workbench.close();
        workbench = make();
        await until(workbench.auth,id,"pending");
        f.tabs.get(id)!.url="https://service.example/search";
        if (scenario === "stale" || scenario === "cancelled") {
          if (scenario === "stale") await store.db.query("UPDATE unit_runs SET attempt=attempt+1 WHERE id=?").run(attempt.id);
          else {
            expect(await workbench.auth.cancel(id,project.id,"admin")).toBe("cancelled");
            expect(await store.getUnitRun(run.id,attempt.id)).toMatchObject({status:"blocked",error:"BROWSER_AUTHORIZATION_CANCELLED"});
          }
          expect(await workbench.auth.confirmLogin(id,project.id)).not.toBe("confirmed");
          expect(await completeBrowserResource(store,args)).toEqual([]);
          expect(await store.db.query("SELECT * FROM business_resource_grants WHERE unit_id=?").all(unit.id)).toEqual([]);
          expect(dispatched).toEqual([]);
          continue;
        }
        expect(await workbench.auth.confirmLogin(id,project.id)).toBe("confirmed");
        await until(workbench.auth,id,"applied");
        expect(await recoverBusinessResourceWaits(store)).toEqual([]);
        expect(await store.getUnitRun(run.id,attempt.id)).toMatchObject({status:scenario==="paused"?"paused":"queued",attempt:1});
        expect(dispatched).toEqual(scenario==="paused"?[]:[run.id]);
        expect(await store.getActionRequest("action:"+id)).toMatchObject({status:"applied"});
        if (scenario==="paused") expect((await workbench.auth.find(id))?.detail).toContain("暂停");
      } finally { await workbench.close(); f.store.close(); }
    }
  } finally { await app.shutdown(); rmSync(root,{recursive:true,force:true}); }
});

test("cancelling a direct login closes only its waiting attempt and preserves an independent pause", async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-login-cancel-"));
  const sync = createApp({dbPath:":memory:",legacyPath:":memory:",storageRoot:join(root,"sync"),dispatchWork:false});
  const asyncApp = createAsyncApp({root:join(root,"async"),env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"}});
  const asyncStore = await asyncApp.store;
  try {
    for (const mode of ["sync","async"] as const) for (const paused of [false,true]) {
      const app = mode === "sync" ? sync : asyncApp;
      const store = await app.store;
      const workbench = await app.browserWorkbench;
      const system = await store.createBusinessSystem({name:"Direct login cancellation"});
      const project = await store.createIntake({business_system_id:system.id,name:"Customer",skip_default_units:true});
      const unit = await store.createBusinessUnit({id:"op-" + Number(paused),businessSystemId:system.id,projectId:project.id,
        kind:"operator",name:"Operator",status:"ready",metadata:{}});
      const run = mode === "sync" ? sync.store.createBusinessRun(system.id)! : await asyncStore.createBusinessRun({businessSystemId:system.id});
      const owner = createUnitRunOwner();
      const attempt = mode === "sync" ? sync.store.claimUnitRun(run.id,unit.id,"test",owner)!
        : (await asyncStore.claimUnitRun(run.id,unit.id,owner.token))!;
      const login = operatorLoginSignal(unit,attempt,{name:"SITE_LOGIN",entry:"https://example.com/login",purpose:"Read",
        ...(paused && {machineId:"publish"})});
      const pending = mode === "sync" ? sync.store.waitForOperatorPermission(login,[],owner.token)!
        : await asyncStore.recordOperatorSignalAndWake(login,owner.token,"waiting-foreman-action");
      const id = String(pending.signal.id);
      if (paused) await store.pauseBusinessRun(run.id);
      const cancel = () => workbench.auth.cancel(id,project.id,"admin");
      if (!paused) {
        expect(await cancel()).toBe("cancelled");
      } else {
        // Simulate a restart between persisting ticket cancellation and closing the wait.
        await store.db.query("UPDATE browser_authorizations SET status='cancelled',next_poll=1 WHERE id=?").run(id);
        await workbench.auth.tick();
      }
      expect((await store.getUnitRun(run.id,attempt.id))?.error).toBe("BROWSER_AUTHORIZATION_CANCELLED");
      expect(await store.getActionRequest("action:"+id)).toMatchObject({status:"cancelled"});
      expect(await store.getForemanMessage(pending.envelope!.id)).toMatchObject({status:"cancelled"});
      expect(await store.db.query("SELECT status FROM operator_foreman_signals WHERE id=?").get(id)).toEqual({status:"cancelled"});
      expect(await store.db.query("SELECT status FROM human_action_cards WHERE source_ref=? AND kind='browser_authorization'").get(id)).toEqual({status:"cancelled"});
      expect((await store.getBusinessRun(run.id))?.status).toBe(paused ? "paused" : "failed");
      if (paused) expect((await store.resumeBusinessRun(run.id))?.status).toBe("failed");
      await store.recoverOperatorFaults();
      expect(await store.db.query("SELECT * FROM operator_faults WHERE unit_run_id=?").all(attempt.id)).toHaveLength(0);
      await store.retryBusinessRun(run.id);
      expect(await cancel()).toBe("cancelled");
      expect(await store.getUnitRun(run.id,attempt.id)).toMatchObject({status:"queued",attempt:2});
      expect(await workbench.auth.confirmLogin(id,project.id)).toBe("conflict");
      expect(await store.db.query("SELECT * FROM business_resource_grants WHERE unit_id=?").all(unit.id)).toHaveLength(0);
    }
  } finally {
    await Promise.all([sync.shutdown(),asyncApp.shutdown()]);
    rmSync(root,{recursive:true,force:true});
  }
});

test("cancelled authorization retries partial cleanup after restart and preserves unrelated tabs", async () => {
  const f = fixture();
  const auth = f.create();
  const restored = f.create();
  try {
    const ticket = await auth.start(provider("pkce",f.base));
    await until(auth,ticket.id,"pending");
    await auth.close();
    f.tabs.set("unrelated",{id:"unrelated",url:origin+"/authorize",title:"Unrelated"});
    f.tabs.set("first",{id:"first",url:origin+"/authorize",title:"First popup",openerId:ticket.id});
    f.tabs.set("second",{id:"second",url:origin+"/authorize",title:"Second popup",openerId:"first"});
    const close = f.chrome.closeAuthorizationTabs.bind(f.chrome);
    let notifyInterrupted!: () => void;
    const interrupted = new Promise<void>(resolve => { notifyInterrupted = resolve; });
    f.chrome.closeAuthorizationTabs = async () => {
      f.closedTabs.push("second");
      f.tabs.delete("second");
      notifyInterrupted();
      throw Error("Chrome disconnected partway through cleanup");
    };
    expect(await restored.cancel(ticket.id,f.base.projectId,"admin","other-card")).toBe("denied");
    expect(await restored.cancel(ticket.id,f.base.projectId,"admin",ticket.cardId)).toBe("cancelled");
    await interrupted;
    await restored.close();
    expect(f.closedTabs).toContain("second");
    expect((await restored.find(ticket.id))?.next_poll).toBeGreaterThan(0);
    f.chrome.closeAuthorizationTabs = close;
    const restarted = f.create();
    try {
      await restarted.tick();
      expect((await restarted.find(ticket.id))?.next_poll).toBe(0);
      expect(f.closedTabs.slice(-2)).toEqual(["first",ticket.id]);
      expect([...f.tabs.keys()]).toEqual(["unrelated"]);
      expect(await restarted.cancel(ticket.id,f.base.projectId,"admin",ticket.cardId)).toBe("cancelled");
    } finally { await restarted.close(); }
  } finally {
    await auth.close();
    await restored.close();
    f.store.close();
  }
});

test("OAuth callback cannot commit when cancellation wins the active exchange", async () => {
  let notifyExchange!: () => void;
  let finishExchange!: () => void;
  const entered = new Promise<void>(resolve => { notifyExchange = resolve; });
  const ready = new Promise<void>(resolve => { finishExchange = resolve; });
  const f = fixture((async () => {
    notifyExchange();
    await ready;
    return Response.json({access_token:token});
  }) as typeof fetch);
  const auth = f.create();
  try {
    const ticket = await auth.start(provider("pkce",f.base));
    await until(auth,ticket.id,"pending");
    const state = new URL(f.tabs.get(ticket.id)!.url).searchParams.get("state")!;
    const exchange = auth.callback(new URL(callback + "?state=" + encodeURIComponent(state) + "&code=" + authCode));
    await entered;
    expect(await auth.cancel(ticket.id,f.base.projectId,"admin",ticket.cardId)).toBe("cancelled");
    finishExchange();
    expect(await exchange).toBe(false);
    await auth.tick();
    expect(f.applied).toEqual([]);
    expect(await f.vault.has("vault://browser/token/" + ticket.id)).toBe(false);
    expect(f.store.getSecretRequest("oauth-" + ticket.id)).toBeUndefined();
  } finally {
    finishExchange();
    await auth.close();
    f.store.close();
  }
});

test("a completed authorization preserves the live tab and stored OAuth credential", async () => {
  const f = fixture((async () => Response.json({access_token:token})) as typeof fetch);
  let notifyCompletion!: () => void;
  let finishCompletion!: () => void;
  const finishing = new Promise<void>(resolve => { notifyCompletion = resolve; });
  const ready = new Promise<void>(resolve => { finishCompletion = resolve; });
  const auth = new BrowserAuthorizations(f.store,f.chrome,f.vault,async () => { notifyCompletion(); await ready; },
    {localTest:true,send:(async () => Response.json({access_token:token})) as typeof fetch});
  try {
    const ticket = await auth.start(provider("pkce",f.base));
    await until(auth,ticket.id,"pending");
    const state = new URL(f.tabs.get(ticket.id)!.url).searchParams.get("state")!;
    expect(await auth.callback(new URL(callback + "?state=" + encodeURIComponent(state) + "&code=" + authCode))).toBe(true);
    await finishing;
    expect(await auth.cancel(ticket.id,f.base.projectId,"admin",ticket.cardId)).toBe("conflict");
    finishCompletion();
    await until(auth,ticket.id,"applied");
    expect(await auth.cancel(ticket.id,f.base.projectId,"admin",ticket.cardId)).toBe("conflict");
    const credential = f.store.getSecretRequest("oauth-" + ticket.id)!;
    expect(await f.vault.get(credential.vaultRef)).toBe(token);
    expect(f.tabs.has(ticket.id)).toBe(true);
  } finally {
    finishCompletion();
    await auth.close();
    f.store.close();
  }
});

test("background listener requires the authenticated marker on a related verification page after restart", async () => {
  const f = fixture();
  const auth = f.create();
  const restored = f.create();
  try {
    const spec = loginSpec({ ...f.base, mode: "web", entry: origin + "/login", match: {
      origin, pathPrefix: "/account", selector: "#account", text: "Warehouse East",
    } }, callback, true);
    const ticket = await auth.start(spec);
    await until(auth, ticket.id, "pending");
    const legacyMatch = { ...spec.match, text: "Warehouse East", exactText: true };
    f.store.db.query("UPDATE browser_authorizations SET config=?,detail=? WHERE id=?")
      .run(JSON.stringify({...spec,match:legacyMatch}),"登录账号与申请不符",ticket.id);
    expect(await auth.start(spec)).toMatchObject({id:ticket.id,cardId:ticket.cardId});
    expect(f.store.listHumanActionCards().find((card) => card.id === ticket.cardId)?.expiresAt).toBeUndefined();
    expect(f.store.expireHumanActionCards("2099-01-01T00:00:00.000Z").expired).toEqual([]);
    const login = await auth.location(ticket.id);
    const marker = { title: "Account", accountText: "Warehouse West" };
    f.tabs.set("outside", { id:"outside",url:origin+"/account",...marker });
    f.tabs.set("unapproved-origin", { id:"unapproved-origin",openerId:login.tabId,url:"https://other.example/account",...marker });
    f.tabs.set("same-prefix", { id:"same-prefix",openerId:login.tabId,url:origin+"/accounts",...marker });
    f.tabs.set("bare-origin", { id:"bare-origin",openerId:login.tabId,url:origin+"/",...marker });
    f.tabs.set("blank", { id:"blank",openerId:login.tabId,url:"about:blank",...marker });
    await auth.tick();
    expect(await auth.progress(ticket.id)).toEqual({code:"no_verification_page"});
    f.tabs.set("popup", { id:"popup",openerId:login.tabId,url:origin+"/account",title:"Account" });
    await auth.tick();
    expect((await auth.find(ticket.id))?.status).toBe("pending");
    expect(await auth.progress(ticket.id)).toEqual({code:"account_marker_missing"});
    expect(await auth.cardStatus(ticket.id, (projectId) => projectId === f.base.projectId, true))
      .toMatchObject({stage:"waiting",origin,mode:"web",canOpenVerification:true,
        verification:{code:"account_marker_missing",verificationOriginPath:origin+"/account"}});
    expect(await auth.cardStatus(ticket.id, () => false, true)).toBeUndefined();
    f.tabs.set("popup", {...f.tabs.get("popup")!,...marker,hiddenMarker:true});
    await auth.tick();
    expect((await auth.find(ticket.id))?.status).toBe("pending");
    await auth.close();
    f.tabs.get("popup")!.hiddenMarker = false;
    await until(restored, ticket.id, "applied");
    await restored.tick();
    expect(await restored.location(ticket.id)).toMatchObject({ status: "applied", tabId: "popup" });
    expect(await restored.cardStatus(ticket.id, () => true, true)).toEqual({ stage: "applied", origin, mode: "web" });
    expect(f.applied).toEqual([{ signalId: f.base.signalId, secretId: undefined }]);
    expect(f.store.listHumanActionCards().find((card) => card.id === ticket.cardId)?.status).toBe("applied");
  } finally {
    await auth.close();
    await restored.close();
    f.store.close();
  }
});

test("an Operator login survives restart, confirms only the requested site and reuses its tab once", async () => {
  const f = fixture();
  const system = f.store.createBusinessSystem({name:"Topic search"});
  const project = f.store.createIntake({name:"Search",business_system_id:system.id,skip_default_units:true});
  const unit = f.store.createBusinessUnit({id:"search",businessSystemId:system.id,projectId:project.id,
    kind:"operator",name:"Operator",status:"ready",metadata:{}});
  const run = f.store.createBusinessRun(system.id)!;
  const owner = createUnitRunOwner();
  const attempt = f.store.claimUnitRun(run.id,unit.id,"search",owner)!;
  const entry = "https://service.example/login";
  const input = operatorLoginSignal(unit,attempt,{name:"SEARCH_BROWSER",entry,purpose:"搜索主题"});
  const wait = f.store.waitForOperatorPermission(input,["partial"],owner.token)!;
  const id = wait.signal.id;
  const dispatched:string[] = [];
  const workbench = new BrowserWorkbench(f.chrome,f.store,f.vault,runId=>dispatched.push(runId));
  try {
    await until(workbench.auth,id,"pending");
    expect(f.tabs.get(id)?.url).toBe(entry);
    const ticket = await workbench.auth.find(id);
    expect(JSON.parse(ticket!.config)).toMatchObject({mode:"web",name:"SEARCH_BROWSER",projectId:project.id,signalId:id});
    const runtime = new BrowserMachineRuntime(f.store.db,f.chrome);
    const list = (unitId:string) => runtime.operatorSession("browser.session.list",{},
      {unitId,unitRunId:attempt.id,runId:run.id,businessSystemId:system.id},async()=>true);
    expect(await list(unit.id)).toMatchObject({items:[]});
    const original = f.tabs.get(id)!;
    f.tabs.delete(id);
    const pending = await workbench.auth.cardStatus(id, () => true, true);
    expect(pending).toMatchObject({ stage: "waiting", mode: "web", needsLoginPage: true });
    expect(pending?.canConfirmLogin).toBeUndefined();
    expect((await workbench.auth.cardStatus(id, () => true, false))?.needsLoginPage).toBeUndefined();
    expect(dispatched).toEqual([]);
    f.tabs.set(id, original);
    const ready = await workbench.auth.cardStatus(id, () => true, true);
    expect(ready?.canConfirmLogin).toBe(true);
    expect(ready?.needsLoginPage).toBeUndefined();
    f.tabs.get(id)!.url = "https://other.example/account";
    expect(await workbench.auth.confirmLogin(id,project.id)).toBe("conflict");
    f.tabs.get(id)!.url = "https://service.example/search";
    expect(await workbench.auth.confirmLogin(id,project.id)).toBe("confirmed");
    await until(workbench.auth,id,"applied");
    expect(await workbench.auth.confirmLogin(id,project.id)).toBe("confirmed");
    expect(dispatched).toEqual([run.id]);
    expect(f.store.getUnitRun(run.id,attempt.id)).toMatchObject({status:"queued",attempt:1,outputs:["partial"]});
    expect(await list(unit.id)).toMatchObject({items:[{id,name:"SEARCH_BROWSER",origin:"https://service.example"}]});
    expect(await list("another-unit")).toMatchObject({items:[]});
    expect(f.store.getForemanMessage(wait.envelope.id)?.businessStatus).toBe("applied");
    let requests = 0, stops = 0;
    const mailbox = openOperatorMailbox(()=>{requests++;},async (op,args)=>runtime.operatorSession(op,args,
      {unitId:unit.id,unitRunId:attempt.id,runId:run.id,businessSystemId:system.id},async()=>true),undefined,undefined,()=>{stops++;});
    try {
      const ask = (extra:Record<string,unknown>) => mailboxRequest("browser.authorization.request",
        {name:"SEARCH_BROWSER",entry,purpose:"搜索主题",...extra},{ctl:mailbox.root,timeoutMs:3000,pollIntervalMs:5});
      expect(await ask({})).toMatchObject({ok:true,result:{status:"available",sessionId:id}});
      expect([requests,stops]).toEqual([0,0]);
      const checks:string[] = [];
      f.chrome.sessionHealth = async (_,tabId,site,_marker,background) => {
        if (background) checks.push(site);
        return { state:f.tabs.has(tabId) ? "reachable" : "missing",checkedAt:f.store.clock.now().toISOString() };
      };
      f.tabs.delete(id);
      await workbench.auth.tick();
      await workbench.auth.tick();
      expect(checks).toEqual(["https://service.example"]);
      expect(f.tabs.has(id)).toBe(false);
      expect(await list(unit.id)).toMatchObject({items:[{id,health:{state:"missing"},recoverable:true}]});
      expect(await ask({reauthorize:true,requestId:"lost-tab"})).toMatchObject({ok:true,result:{status:"available",sessionId:id}});
      expect([requests,stops]).toEqual([0,0]);
      f.tabs.set(id,{id,url:entry,title:"Please log in"});
      expect(await ask({entry:"https://unrelated.example/login"})).toMatchObject({ok:true,result:{status:"waiting_human"}});
      expect(await ask({reauthorize:true,requestId:"expired"})).toMatchObject({ok:true,result:{status:"waiting_human"}});
      expect([requests,stops]).toEqual([2,2]);
    } finally {await mailbox.stop(); mailbox.remove();}
    expect(f.store.listHumanActionCards().filter(c=>c.kind==="browser_authorization")).toHaveLength(1);
  } finally { await workbench.close(); f.store.close(); }
});

test("applied web health rules stay scoped and independent of authorization on both stores", {timeout:25_000}, async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-session-health-"));
  const app = createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"}});
  try {
    for (const mode of ["sync","async"] as const) {
      const f = fixture();
      const store = mode === "sync" ? f.store : await app.store;
      const db = store.db;
      const system = await store.createBusinessSystem({name:"Scoped health checks"});
      const intake = {name:"Site",business_system_id:system.id,businessSystemId:system.id,skip_default_units:true,skipDefaultUnits:true};
      const project = await store.createIntake(intake);
      const unit = await store.createBusinessUnit({id:"unit",businessSystemId:system.id,projectId:project.id,
        kind:"operator",name:"Operator",status:"ready",metadata:{}});
      const id = "applied-web";
      const site = "https://service.example";
      const config = {mode:"web",accountId:account,projectId:project.id,signalId:id,entry:site+"/start",name:"SITE"};
      await db.query(`INSERT INTO operator_foreman_signals
        (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,source,dedupe_key,status,created_at,updated_at,required_resource,requested_action)
        VALUES (?,'prior','attempt',?,?,?,'resource_request','blocking','Login','resource_dispatch',?,'resolved',?,?,?,'browser.authorization.request')`)
        .run(id,unit.id,system.id,project.id,id,unit.updatedAt,unit.updatedAt,config.name);
      await db.query(`INSERT INTO browser_authorizations (id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
        VALUES (?,'applied',?,?,?,0,5,'confirmed-by-admin')`).run(id,JSON.stringify(config),id,unit.updatedAt);
      await db.query("INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,?,'browser_account',?,?)")
        .run(unit.id,config.name,account,unit.updatedAt);
      await db.query("INSERT INTO business_resource_resolutions (signal_id,name,kind,resource_id) VALUES (?,?,'browser_account',?)")
        .run(id,config.name,account);
      const baseline = await db.query("SELECT * FROM browser_authorizations WHERE id=?").get(id);
      const seen: Array<BrowserCondition | undefined> = [];
      f.chrome.sessionHealth = async (accountId,tabId,origin,marker,background) => {
        expect([accountId,tabId,origin]).toEqual([account,id,site]);
        if (background) seen.push(marker);
        return {state:marker?.selector==="#menu" ? "verified" : "reachable",checkedAt:store.timestamp()};
      };
      f.chrome.lastSessionCheck = () => undefined;
      const workbench = new BrowserWorkbench(f.chrome,store,f.vault,()=>{throw Error("unexpected dispatch");});
      const admin = {admin:true,mailbox:false,canProject:()=>true};
      const post = (input:Record<string,unknown>,scope:Parameters<BrowserWorkbench["handle"]>[1]=admin) =>
        workbench.handle(new Request("http://localhost/api/v1/browser/authorizations/"+id+"/health",{
          method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({projectId:project.id,...input}),
        }),scope);
      const mailbox = openForemanMailbox({inboxId:"claimed",projectId:project.id,projectSystem:()=>system.id,
        systems:new Set([system.id]),canWrite:()=>true,ownsClaim:()=>true}, req=>
          workbench.handle(req,{admin:false,mailbox:true,inboxId:browserMailboxInbox(req),canProject:()=>true}));
      const send = (input:Record<string,unknown>)=>mailboxRequest("browser.authorization.health",
        {projectId:project.id,authorizationId:id,...input},{ctl:mailbox.root,timeoutMs:3000,pollIntervalMs:5});
      const discover = (changes:Record<string,unknown> = {})=>mailboxRequest("browser.authorization.list",
        {projectId:project.id,...changes},{ctl:mailbox.root,timeoutMs:3000,pollIntervalMs:5});
      const rule = {operation:"set",origin:site,pathPrefix:"/user",selector:"#menu",text:"Fixture label",exactText:true};
      const list = () => new BrowserMachineRuntime(db,f.chrome).operatorSession("browser.session.list",{},
        {unitId:unit.id,unitRunId:"new-attempt",runId:"new-run",businessSystemId:system.id},async()=>true);
      try {
        expect(await discover({name:config.name})).toMatchObject({ok:true,result:{items:[{
          authorizationId:id,unitId:unit.id,origin:site,name:config.name,healthRuleConfigured:false}],nextCursor:null}});
        expect(await discover({name:"OTHER"})).toMatchObject({ok:true,result:{items:[]}});
        expect(await discover({projectId:"other"})).toMatchObject({ok:false});
        expect(await (await post({operation:"get"})).json()).toMatchObject({configured:false,health:{state:"reachable"}});
        expect((await post(rule,{...admin,admin:false})).status).toBe(403);
        expect((await post(rule,{...admin,mailbox:true,inboxId:"forged"})).status).toBe(403);
        expect((await post(rule,{...admin,canProject:()=>false})).status).toBe(403);
        expect((await post({...rule,projectId:"other"})).status).toBe(403);
        expect(await send({...rule,projectId:"other"})).toMatchObject({ok:false});
        for (const invalid of [{origin:"https://other.example"},{origin:site+"/other"},{selector:"body"},{selector:"*"},{selector:"script"},
          {selector:"input[type=password]"},{pathPrefix:"//other"},{pathPrefix:"/user?key"},{exactText:1},{text:undefined},{script:"return true"}]) {
          expect((await post({...rule,...invalid})).status).toBe(400);
        }
        expect(await send({...rule,selector:'a[href*="/profile/"]'})).toMatchObject({ok:true,result:{configured:true}});
        expect(await discover()).toMatchObject({ok:true,result:{items:[{authorizationId:id,healthRuleConfigured:true}]}});
        await db.query("UPDATE browser_session_health_rules SET rule_json=? WHERE authorization_id=?").run("{",id);
        expect(await list()).toMatchObject({items:[{id,healthRuleConfigured:false,health:{state:"reachable"}}]});
        expect(await send(rule)).toMatchObject({ok:true,result:{configured:true,health:{state:"verified"}}});
        expect(await list()).toMatchObject({items:[{id,healthRuleConfigured:true,health:{state:"verified"}}]});
        expect(JSON.stringify(await list())).not.toContain("Fixture label");
        seen.length = 0;
        const restarted = new BrowserAuthorizations(store,f.chrome,f.vault,async()=>{throw Error("unexpected login");});
        try {await restarted.tick(); await restarted.tick();} finally {await restarted.close();}
        expect(seen).toEqual([{origin:site,pathPrefix:"/user",selector:"#menu",text:"Fixture label",exactText:true}]);
        expect(await (await post({...rule,selector:"#other"})).json()).toMatchObject({configured:true,health:{state:"reachable"}});
        expect(await send({operation:"get"})).toMatchObject({ok:true,result:{configured:true,health:{state:"reachable"}}});
        expect((await post({operation:"clear",selector:"#other"})).status).toBe(400);
        expect(await send({operation:"clear"})).toMatchObject({ok:true,result:{configured:false}});
        expect(await list()).toMatchObject({items:[{id,healthRuleConfigured:false}]});
        expect(await db.query("SELECT * FROM browser_session_health_rules").all()).toHaveLength(0);
        expect(await db.query("SELECT * FROM browser_authorizations WHERE id=?").get(id)).toEqual(baseline);
        expect(await db.query("SELECT * FROM human_action_cards").all()).toHaveLength(0);
        await db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=?").run(unit.updatedAt,unit.id);
        expect((await post(rule)).status).toBe(403);
        expect(await send({operation:"get"})).toMatchObject({ok:false});
        expect(await discover()).toMatchObject({ok:true,result:{items:[]}});
      } finally {await mailbox.stop(); mailbox.remove(); await workbench.close(); f.store.close();}
    }
  } finally {await app.shutdown(); rmSync(root,{recursive:true,force:true});}
});

test("restart recovers expiry-only web cards for live resource waits and dispatches the original run once", async () => {
  const f = fixture();
  const dispatched: string[] = [];
  const create = () => new BrowserAuthorizations(f.store,f.chrome,f.vault,async spec => {
    dispatched.push(...await completeBrowserResource(f.store,{signalId:spec.signalId,name:spec.name,accountId:spec.accountId}));
    return "resumed";
  });
  const auth = create();
  const restarted = create();
  const expiredAt = "2000-01-01T00:00:00.000Z";
  const system = f.store.createBusinessSystem({name:"Legacy browser waits"});
  const project = f.store.createIntake({name:"Legacy browser",business_system_id:system.id,skip_default_units:true});
  const unit = f.store.createBusinessUnit({id:"legacy-web-operator",businessSystemId:system.id,projectId:project.id,
    kind:"operator",name:"Legacy Operator",status:"ready",metadata:{}});
  async function seed(name: string, decision: "pending" | "cancelled" | "missing" | "granted" | "revoked") {
    const run = f.store.createBusinessRun(system.id,"manual",{},[],false)!;
    const owner = createUnitRunOwner();
    const attempt = f.store.claimUnitRun(run.id,unit.id,name,owner)!;
    const wait = f.store.waitForOperatorPermission({
      ...businessResourceSignal(unit,attempt,new Map([[name,"Legacy login"]])),dedupeKey:attempt.id+":legacy-login",
    },[],owner.token)!;
    const spec = loginSpec({...f.base,projectId:project.id,signalId:decision === "missing" ? "missing-signal" : wait.signal.id,name,
      mode:"web",entry:origin+"/login",match:{origin,pathPrefix:"/account",selector:"#account",text:"Warehouse East"}},callback,true);
    const ticket = await auth.start(spec, f.store, () => {});
    const tabId = ticket.id;
    f.tabs.set(tabId,{id:tabId,url:origin+"/account",title:"Account",accountText:"Warehouse East"});
    f.store.db.query("UPDATE browser_authorizations SET status='failed',tab_id=?,expires=?,detail='授权已过期' WHERE id=?")
      .run(tabId,expiredAt,ticket.id);
    const cardStatus = decision === "cancelled" ? "cancelled" : "rejected";
    f.store.db.query("UPDATE human_action_cards SET status=?,expires_at=? WHERE id=?").run(cardStatus,expiredAt,ticket.cardId);
    if (decision === "granted" || decision === "revoked") {
      f.store.db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,revoked_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run(unit.id,name,"browser_account",account,decision === "revoked" ? f.store.timestamp() : null,f.store.timestamp());
    }
    return {run,attempt,ticket,tabId};
  }
  try {
    const live = await seed("LIVE_BROWSER","pending");
    const expired = await seed("EXPIRED_BROWSER","pending");
    const cancelled = await seed("CANCELLED_BROWSER","cancelled");
    const missing = await seed("MISSING_BROWSER","missing");
    const granted = await seed("GRANTED_BROWSER","granted");
    const revoked = await seed("REVOKED_BROWSER","revoked");
    f.store.db.query("UPDATE browser_authorizations SET status='pending',detail='' WHERE id=?").run(expired.ticket.id);
    f.store.db.query("UPDATE human_action_cards SET status='open' WHERE id=?").run(expired.ticket.cardId);
    f.store.expireHumanActionCards();
    await auth.close();
    await restarted.tick();
    await until(restarted,live.ticket.id,"applied");
    await until(restarted,expired.ticket.id,"applied");
    await restarted.tick();
    expect(dispatched.sort()).toEqual([live.run.id,expired.run.id].sort());
    for (const recovered of [live,expired]) {
      expect(await restarted.location(recovered.ticket.id)).toMatchObject({status:"applied",tabId:recovered.tabId,accountId:account});
      expect(f.store.getUnitRun(recovered.run.id,recovered.attempt.id)?.status).toBe("queued");
      expect(f.store.listHumanActionCards().find(card=>card.id===recovered.ticket.cardId)).toMatchObject({status:"applied",expiresAt:undefined});
      expect(f.store.eventsAfter().some(({type,data})=>type==="human-action.updated" && (data as any).id===recovered.ticket.cardId
        && (data as any).status==="open")).toBe(true);
    }
    expect(f.store.listHumanActionCards().filter(card=>card.sourceRef===expired.ticket.id && card.status==="open")).toEqual([]);
    for (const settled of [cancelled,missing,granted,revoked]) {
      expect((await restarted.find(settled.ticket.id))?.status).toBe("failed");
      expect(f.store.getUnitRun(settled.run.id,settled.attempt.id)?.status).toBe("waiting_resources");
    }
  } finally {
    await auth.close();
    await restarted.close();
    f.store.close();
  }
});

test("native handoff targets only a live authorization tab or its popup, then hands back on completion", async () => {
  const f = fixture();
  const auth = f.create();
  try {
    const spec = loginSpec({ ...f.base, mode: "web", entry: origin + "/login", match: {
      origin, pathPrefix: "/account", selector: "#account", text: "Warehouse East",
    } }, callback, true);
    const ticket = await auth.start(spec);
    await until(auth, ticket.id, "pending");
    const root = (await auth.location(ticket.id)).tabId;
    f.tabs.set("unrelated", { id: "unrelated", url: origin + "/another", title: "Machine" });
    f.tabs.set("popup", { id: "popup", openerId: root, url: origin + "/account", title: "Account" });
    f.dialogs.set("popup", "prompt");
    expect(await auth.cardStatus(ticket.id, () => true, true)).toMatchObject({ popup: true, dialog: "prompt" });
    expect((await auth.cardStatus(ticket.id, () => true, false))?.dialog).toBeUndefined();
    f.dialogs.delete("popup");
    expect((await auth.cardStatus(ticket.id, () => true, true))?.dialog).toBeUndefined();
    expect(await auth.nativeTabScope(ticket.id)).toEqual({ accountId: account, tabIds: [root, "popup"] });
    await expect(auth.focusNative(ticket.id, "unrelated")).rejects.toThrow();
    expect(await auth.focusNative(ticket.id)).toEqual({ focused: true });
    expect(f.native).toEqual([{ accountId: account, handoffId: ticket.id, tabId: "popup" }]);
    f.tabs.delete("popup");
    await auth.focusNative(ticket.id);
    expect(f.native.at(-1)).toEqual({ accountId: account, handoffId: ticket.id, tabId: root });
    expect(auth.returnNative(ticket.id)).toEqual({ returned: true });
    expect(f.native.at(-1)).toEqual({ accountId: account, handoffId: ticket.id });
    await auth.focusNative(ticket.id);
    f.tabs.set("second-popup", { id: "second-popup", openerId: root, url: origin + "/account", title: "Account", accountText: "Warehouse East" });
    await until(auth, ticket.id, "applied");
    expect(f.native.at(-1)).toEqual({ accountId: account, handoffId: ticket.id });
    await expect(auth.focusNative(ticket.id)).rejects.toThrow();
    expect(f.tabs.has("unrelated")).toBe(true);
  } finally {
    await auth.close();
    f.store.close();
  }
});

test("PKCE validates callback state, exchanges a code once, and keeps the token in the Vault", async () => {
  let exchanges = 0;
  let challenge = "";
  const send = (async (request: string, init: RequestInit) => {
    expect(request).toBe(origin + "/token");
    const data = init.body as URLSearchParams;
    exchanges++;
    expect(data.get("grant_type")).toBe("authorization_code");
    expect(data.get("code")).toBe(authCode);
    expect(data.get("redirect_uri")).toBe(callback);
    expect(createHash("sha256").update(data.get("code_verifier")!).digest("base64url")).toBe(challenge);
    return Response.json({ access_token: token, token_type: "Bearer", expires_in: 3600 });
  }) as typeof fetch;
  const f = fixture(send);
  const auth = f.create();
  try {
    const ticket = await auth.start(provider("pkce", f.base));
    await until(auth, ticket.id, "pending");
    const redirect = new URL(f.tabs.get((await auth.location(ticket.id)).tabId)!.url);
    expect(redirect.searchParams.get("code_challenge_method")).toBe("S256");
    challenge = redirect.searchParams.get("code_challenge")!;
    expect(await auth.callback(new URL(callback + "?code=" + authCode + "&state=" + ticket.id + ".wrong"))).toBe(false);
    expect(exchanges).toBe(0);
    const valid = new URL(callback);
    valid.searchParams.set("code", authCode);
    valid.searchParams.set("state", redirect.searchParams.get("state")!);
    expect(await auth.callback(valid)).toBe(true);
    expect(await auth.callback(valid)).toBe(false);
    await until(auth, ticket.id, "applied");
    expect(exchanges).toBe(1);
    const secret = f.store.getSecretRequest(f.applied[0].secretId!);
    expect(secret?.status).toBe("available");
    expect(await f.vault.get(secret!.vaultRef)).toBe(token);
    const publicData = JSON.stringify({ location: await auth.location(ticket.id), secret, cards: f.store.listHumanActionCards(), row: await auth.find(ticket.id) });
    expect(publicData).not.toContain(token);
    expect(publicData).not.toContain(authCode);
    expect(publicData).not.toContain(valid.searchParams.get("state"));
  } finally {
    await auth.close();
    f.store.close();
  }
});

test("device code polling backs off when the provider asks and grants only after success", async () => {
  let polls = 0;
  const send = (async (request: string, init: RequestInit) => {
    const data = init.body as URLSearchParams;
    if (request === origin + "/authorize") {
      expect(data.get("client_id")).toBe("local-public-client");
      return Response.json({ device_code: "fixture-private-device-code", user_code: "MAO-DEMO", verification_uri: origin + "/device", interval: 5, expires_in: 600 });
    }
    expect(request).toBe(origin + "/token");
    expect(data.get("device_code")).toBe("fixture-private-device-code");
    polls++;
    if (polls === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
    if (polls === 2) return Response.json({ error: "slow_down" }, { status: 400 });
    return Response.json({ access_token: token, token_type: "Bearer" });
  }) as typeof fetch;
  const f = fixture(send);
  const auth = f.create();
  try {
    const ticket = await auth.start(provider("device", f.base));
    await until(auth, ticket.id, "pending");
    const location = await auth.location(ticket.id);
    expect(location.userCode).toBe("MAO-DEMO");
    expect(await auth.cardStatus(ticket.id, () => true, true)).toEqual({ stage: "waiting", origin, mode: "device",
      canFocus: true, nativeFocused: false, popup: false, nativeDesktop: true, userCode: "MAO-DEMO" });
    expect(await auth.cardStatus(ticket.id, () => true, false)).toEqual({ stage: "waiting", origin, mode: "device" });
    expect(JSON.stringify(location)).not.toContain("fixture-private-device-code");
    const due = () => f.store.db.query("UPDATE browser_authorizations SET next_poll=0 WHERE id=?").run(ticket.id);
    due();
    await auth.tick();
    expect(polls).toBe(1);
    expect(f.applied).toHaveLength(0);
    due();
    await auth.tick();
    expect(polls).toBe(2);
    expect((await auth.find(ticket.id))?.poll_seconds).toBe(10);
    await auth.tick();
    expect(polls).toBe(2);
    due();
    await until(auth, ticket.id, "applied");
    expect(polls).toBe(3);
    expect(f.applied).toHaveLength(1);
    expect((await auth.location(ticket.id)).userCode).toBeUndefined();
  } finally {
    await auth.close();
    f.store.close();
  }
});

test("status ticket streams a single sanitized card and rejects workspace traffic", async () => {
  const chrome = { subscribe: () => () => {} } as unknown as ManagedBrowser;
  const f = fixture();
  const auth = f.create();
  const sockets = new WorkbenchSockets(chrome, auth, new FakeClock(), () => true);
  try {
    const spec = loginSpec({ ...f.base, mode: "web", entry: origin + "/login?opaque=private-path-token", match: {
      origin, pathPrefix: "/account", selector: "#account", text: "Private account name",
    } }, callback, true);
    const ticket = await auth.start(spec);
    await until(auth, ticket.id, "pending");
    const issued = sockets.authorizationTicket(origin, () => auth.cardStatus(ticket.id, () => true, true))!;
    const request = new Request(origin + "/api/v1/browser/socket", { headers: { origin, "sec-websocket-protocol": "mao.browser.v1," + issued.ticket } });
    let socketData: ViewerSocket["data"] | undefined;
    expect(sockets.upgrade(request, { upgrade(_, options) { socketData = options.data; return true; } })).toBeUndefined();
    const frames: Array<string | Uint8Array> = [];
    let closed = 0;
    const viewer = socketData!.viewer;
    viewer.open({ data: socketData!, send: (frame) => frames.push(frame), close: (code) => { closed = code ?? 0; }, getBufferedAmount: () => 0 });
    for (let attempt = 0; attempt < 10 && !frames.length; attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(frames).toEqual([JSON.stringify({ type: "authorization_status", status: {
      stage: "waiting", mode: "web", origin, canFocus: true, nativeFocused: false, popup: false, nativeDesktop: true,
      canOpenVerification:true,canConfirmLogin:true,verification:{code:"no_verification_page",verificationOriginPath:origin+"/account"},
    } })]);
    f.store.cancelHumanActionCard(ticket.cardId, "admin");
    sockets.changed();
    for (let attempt = 0; attempt < 10 && frames.length < 2; attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(frames.at(-1)).toBe(JSON.stringify({ type: "authorization_status", status: { stage: "cancelled", mode: "web", origin } }));
    viewer.receive(JSON.stringify({ type: "watch", workspace: true, authorization: "another-id" }));
    expect(closed).toBe(1008);
    expect(frames).toHaveLength(2);
  } finally {
    sockets.close();
    await auth.close();
    f.store.close();
  }
});

test("native focus route accepts only a live card, selects its popup server-side and rejects supplied targets", async () => {
  const f = fixture();
  const system = f.store.createBusinessSystem({name:"Desktop handoff fixture"});
  const project = f.store.createIntake({name:"Authorization",business_system_id:system.id,skip_default_units:true});
  const unit = f.store.createBusinessUnit({id:"desktop-operator",businessSystemId:system.id,projectId:project.id,
    kind:"operator",name:"Desktop Operator",status:"ready",metadata:{}});
  const run = f.store.createBusinessRun(system.id,"manual",{},[],true)!;
  const pending = f.store.listUnitRuns(run.id)[0];
  const resource = businessResourceSignal(unit,pending,new Map([["WAREHOUSE_TOKEN","验收桌面授权"]]));
  const queued = f.store.enqueueOperatorSignal({...resource,dedupeKey:"native-focus-api"});
  f.store.db.query("UPDATE unit_runs SET status='waiting_resources',error='waiting-foreman-action',waiting_foreman_id=? WHERE id=?")
    .run(queued.envelope.id,pending.id);
  const workbench = new BrowserWorkbench(f.chrome,f.store,f.vault,() => {},{localTest:true});
  try {
    const spec = loginSpec({...f.base,projectId:project.id,signalId:queued.signal.id,mode:"web",entry:origin+"/login",match:{
      origin,pathPrefix:"/account",selector:"#account",text:"Warehouse East",
    }},callback,true);
    const ticket = await workbench.auth.start(spec);
    await until(workbench.auth,ticket.id,"pending");
    const root = (await workbench.auth.location(ticket.id)).tabId;
    f.tabs.set("auth-popup",{id:"auth-popup",openerId:root,title:"Popup",url:origin+"/account"});
    const context: Parameters<BrowserWorkbench["handle"]>[1] = {admin:true,mailbox:false,canProject:(id:string) => id===project.id};
    const request = (operation:string, payload:unknown, access = context) => workbench.handle(
      new Request(origin+"/api/v1/browser/authorizations/"+ticket.id+"/"+operation,{
        method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(payload),
      }),access,
    );
    expect((await request("focus",{tabId:"auth-popup"})).status).toBe(400);
    expect((await request("focus",{}, {...context,admin:false})).status).toBe(403);
    expect((await request("focus",{}, {...context,mailbox:true})).status).toBe(403);
    expect((await request("focus",{}, {...context,canProject:() => false})).status).toBe(403);
    expect(f.native).toHaveLength(0);
    expect(await (await request("focus",{})).json()).toEqual({focused:true});
    expect(f.native.at(-1)).toEqual({accountId:account,tabId:"auth-popup",handoffId:ticket.id});
    expect(await (await request("return",{})).json()).toEqual({returned:true});
    expect(f.native.at(-1)).toEqual({accountId:account,handoffId:ticket.id});
    f.tabs.delete("auth-popup");
    f.tabs.delete(root);
    await workbench.auth.tick();
    expect(f.tabs.has(root)).toBe(false);
    expect(await workbench.auth.cardStatus(ticket.id,() => true,true)).toMatchObject({canFocus:false,nativeDesktop:true});
    f.store.db.query("INSERT INTO browser_card_actions VALUES (?,?,?,?,?,?,?)")
      .run(ticket.id,"prior-revision",root,"prior-document","[]","offered","");
    expect(await (await request("focus",{})).json()).toEqual({focused:true});
    expect(f.tabs.get(root)?.url).toBe(origin+"/login");
    expect(f.native.at(-1)).toEqual({accountId:account,tabId:root,handoffId:ticket.id});
    expect((await workbench.auth.actions.receipt(ticket.id))?.status).toBe("needs_observation");
    expect((await workbench.auth.find(ticket.id))?.status).toBe("pending");
    expect(f.store.listUnitRuns(run.id)[0].id).toBe(pending.id);
    const nativeCount = f.native.length;
    f.tabs.delete(root);
    expect((await request("workbench-ticket",{}, {...context,admin:false})).status).toBe(403);
    expect(f.tabs.has(root)).toBe(false);
    const workbenchTicket = await (await request("workbench-ticket",{})).json();
    expect(typeof workbenchTicket.ticket).toBe("string");
    expect(f.tabs.get(root)?.url).toBe(origin+"/login");
    expect(f.native).toHaveLength(nativeCount);
    const verification = {origin,pathPrefix:"/protected",selector:"#account"};
    expect((await request("verification",{...verification,origin:"https://other.example"})).status).toBe(409);
    expect((await request("verification",{...verification,pathPrefix:"/account/../other"})).status).toBe(409);
    expect((await request("verification",{...verification,selector:"body"})).status).toBe(409);
    expect((await request("verification",verification,{...context,admin:false,mailbox:true,inboxId:"another-inbox"})).status).toBe(403);
    const before = await workbench.auth.find(ticket.id);
    expect(await (await request("verification",verification)).json()).toEqual({updated:true});
    const after = await workbench.auth.find(ticket.id);
    expect(after).toMatchObject({id:ticket.id,tab_id:root,expires:before?.expires});
    expect(JSON.parse(after!.config)).toMatchObject({signalId:spec.signalId,accountId:spec.accountId,match:verification});
    expect((await request("open-verification",{url:origin+"/unapproved"})).status).toBe(400);
    expect((await request("open-verification",{}, {...context,admin:false})).status).toBe(403);
    expect((await request("open-verification",{}, {...context,mailbox:true})).status).toBe(403);
    f.tabs.set("unrelated-protected",{id:"unrelated-protected",url:origin+"/protected",title:"Unrelated",accountText:"Signed in"});
    expect(await (await request("open-verification",{})).json()).toEqual({opened:true});
    expect(await (await request("open-verification",{})).json()).toEqual({opened:true});
    const scope = await workbench.auth.nativeTabScope(ticket.id);
    expect(scope.tabIds).toHaveLength(2);
    expect(f.tabs.get(scope.tabIds.at(-1)!)).toMatchObject({openerId:root,url:origin+"/protected"});
    expect(f.tabs.get(root)?.url).toBe(origin+"/login");
    await workbench.auth.tick();
    expect(await workbench.auth.progress(ticket.id,true)).toEqual({code:"account_marker_missing",verificationOriginPath:origin+"/protected"});
    expect((await workbench.auth.find(ticket.id))?.status).toBe("pending");
    f.store.cancelHumanActionCard(ticket.cardId,"admin");
    f.tabs.delete(root);
    expect((await request("focus",{})).status).toBe(403);
    expect((await request("workbench-ticket",{})).status).toBe(403);
    await workbench.auth.tick();
    expect(f.tabs.has(root)).toBe(false);
  } finally {
    await workbench.close();
    f.store.close();
  }
});

test("a registered homepage needs a visible authenticated marker to verify", async () => {
  const f = fixture();
  const auth = f.create();
  try {
    const spec = loginSpec({...f.base,mode:"web",entry:origin+"/login",match:{origin,pathPrefix:"/",selector:"#account"}},callback,true);
    const ticket = await auth.start(spec);
    await until(auth,ticket.id,"pending");
    const id = (await auth.location(ticket.id)).tabId;
    f.tabs.set(id,{id,url:origin+"/",title:"Public homepage"});
    await auth.tick();
    expect(await auth.progress(ticket.id,true)).toEqual({code:"account_marker_missing",verificationOriginPath:origin+"/"});
    expect(f.applied).toHaveLength(0);
    f.tabs.set(id,{...f.tabs.get(id)!,accountText:"Signed in"});
    await until(auth,ticket.id,"applied");
    expect(f.applied).toHaveLength(1);
  } finally {
    await auth.close();
    f.store.close();
  }
});

for (const matched of [false,true]) test(`admin confirms a live business tab ${matched ? "with" : "without"} an automatic verification rule`, async () => {
  const f = fixture();
  const system = f.store.createBusinessSystem({name:"Manual sign-in fixture"});
  const project = f.store.createIntake({name:"Sign in",business_system_id:system.id,skip_default_units:true});
  const unit = f.store.createBusinessUnit({id:"manual-sign-in-operator",businessSystemId:system.id,projectId:project.id,
    kind:"operator",name:"Operator",status:"ready",metadata:{}});
  const run = f.store.createBusinessRun(system.id,"manual",{},[],true)!;
  const attempt = f.store.listUnitRuns(run.id)[0];
  const pending = f.store.enqueueOperatorSignal({...businessResourceSignal(unit,attempt,new Map([[f.base.name,"Login"]])),
    dedupeKey:"manual-login-confirmation"});
  f.store.db.query("UPDATE unit_runs SET status='waiting_resources',waiting_foreman_id=? WHERE id=?")
    .run(pending.envelope.id,attempt.id);
  const dispatched: string[] = [];
  const workbench = new BrowserWorkbench(f.chrome,f.store,f.vault,id=>{dispatched.push(id);},{localTest:true});
  const admin = {admin:true,mailbox:false,canProject:(id: string)=>id === project.id};
  try {
    const businessOrigin = "https://service.example";
    const spec = loginSpec({...f.base,projectId:project.id,signalId:pending.signal.id,mode:"web",entry:origin+"/login",
      businessOrigin,...(matched && {match:{origin:businessOrigin,pathPrefix:"/account",selector:"#account"}})},callback,true);
    expect(Boolean(spec.match)).toBe(matched);
    const ticket = await workbench.auth.start(spec);
    await until(workbench.auth,ticket.id,"pending");
    const post = (access = admin, payload: object = {}, id = ticket.id) => workbench.handle(
      new Request(`${origin}/api/v1/browser/authorizations/${id}/confirm-login`,{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload),
      }),access);
    expect((await post({...admin,admin:false})).status).toBe(403);
    expect((await post({...admin,mailbox:true})).status).toBe(403);
    expect((await post({...admin,canProject:()=>false})).status).toBe(403);
    expect((await post(admin,{tabId:"supplied"})).status).toBe(400);
    const oauth = await workbench.auth.start(provider("pkce",{...spec,name:"OAUTH"}));
    expect((await post(admin,{},oauth.id)).status).toBe(403);
    f.tabs.set("unrelated",{id:"unrelated",url:businessOrigin+"/account",title:"Unrelated"});
    f.tabs.set("identity-provider",{id:"identity-provider",openerId:ticket.id,url:"https://identity.example/login",title:"Provider"});
    expect((await post()).status).toBe(409);
    expect(await workbench.auth.canConfirmLogin(ticket.id)).toBe(false);
    f.tabs.set("business-popup",{id:"business-popup",openerId:"identity-provider",url:businessOrigin+"/account",title:"Business"});
    expect(await workbench.auth.canConfirmLogin(ticket.id)).toBe(true);
    const confirmed = await Promise.all([post(),post()]);
    for (const response of confirmed) expect(await response.json()).toEqual({confirmed:true});
    await until(workbench.auth,ticket.id,"applied");
    expect(await workbench.auth.find(ticket.id)).toMatchObject({tab_id:"business-popup"});
    expect(f.store.db.query("SELECT answered_by,answer FROM human_action_cards WHERE id=?").get(ticket.cardId)).toEqual({
      answered_by:"admin",answer:JSON.stringify({state:"available",confirmedBy:"admin"}),
    });
    expect(await (await post()).json()).toEqual({confirmed:true});
    expect(dispatched).toEqual([run.id]);
  } finally {
    await workbench.close();
    f.store.close();
  }
});

const acceptanceChrome = process.env.MAO_ACCEPTANCE_CHROME ?? process.env.MAO_TEST_CHROME;
if (acceptanceChrome) {
  test("real Chrome confirms a web authorization after a full-page login redirect and a delayed marker", { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-browser-cross-page-"));
    const store = new SqliteStore(":memory:", ":memory:");
    const values = new Map<string, string>();
    const vault: SecretProvider = {
      kind: "local", status: () => ({ kind: "local", available: true, mode: "local" }),
      async put(ref, value) { values.set(ref, value); },
      async get(ref) { return values.get(ref); },
      async has(ref) { return values.has(ref); },
      async delete(ref) { return values.delete(ref); },
    };
    const site = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/login") return new Response(
          '<title>登录</title><p id="login">login</p><script>setTimeout(() => location.href = "/account", 700)</script>',
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
        if (path === "/account") return new Response(
          '<title>账号</title><p>加载中</p><script>setTimeout(() => { const marker = document.createElement("p"); marker.id = "account"; marker.textContent = "Warehouse East"; document.body.append(marker) }, 900)</script>',
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
        return new Response("missing", { status: 404 });
      },
    });
    const origin = site.url.origin;
    const project = store.createIntake({ name: "Cross page authorization", skip_default_units: true });
    const browser = new ManagedBrowser({ root, executable: acceptanceChrome, allowLoopback: true });
    let auth: BrowserAuthorizations | undefined;
    try {
      browser.setEnabled(true);
      const ready = Date.now() + 20_000;
      while (["starting", "installing"].includes(browser.status().state) && Date.now() < ready) {
        await new Promise<void>(resolve => setTimeout(resolve, 50));
      }
      expect(browser.status()).toMatchObject({ enabled: true, state: "ready" });
      const account = browser.createAccount({ name: "web-auth" });
      auth = new BrowserAuthorizations(store, browser, vault, async () => undefined, { localTest: true });
      const spec = loginSpec({
        projectId: project.id, accountId: account.id, signalId: "real-signal", name: "REAL_TOKEN", mode: "web",
        entry: origin + "/login",
        match: { origin, pathPrefix: "/account", selector: "#account", text: "Warehouse East" },
      }, origin + "/callback", true);
      const ticket = await auth.start(spec);
      const deadline = Date.now() + 25_000;
      let status = "";
      while (Date.now() < deadline) {
        status = (await auth.find(ticket.id))?.status ?? "";
        if (status === "applied") break;
        await new Promise<void>(resolve => setTimeout(resolve, 100));
      }
      expect(status).toBe("applied");
      expect(store.listHumanActionCards().find(card => card.id === ticket.cardId)?.status).toBe("applied");
    } finally {
      await auth?.close();
      await browser.close();
      store.close();
      site.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
