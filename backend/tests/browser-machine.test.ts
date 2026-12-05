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
import { ManagedBrowser, type BrowserTab } from "../src/managed-browser";
import type { BusinessUnit } from "../src/models";
import { operatorMachines } from "../src/operator-machines";
import { createAsyncStorageProviders, closeAsyncStorage } from "../src/storage-factory";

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
  let waitAfterClick = false;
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
    observe: async (_, id, condition) => ({ ...tabs.get(id)!, matches: condition?.selector === "#receipt" ? receipts.has(id) : true }),
    perform: async (_, id, __, action) => {
      const tab = tabs.get(id)!;
      if (action.type === "navigate") tab.url = action.url;
      if (action.type === "waitFor" && action.selector === "#old-submit") throw new FactoryError("BROWSER_ELEMENT_NOT_FOUND", "Fixture selector changed");
      if (action.type === "click") {
        clicks++;
        if (!waitAfterClick) receipts.add(id);
      }
      return { url: tab.url, title: tab.title };
    },
  };
  return { browser, tabs, clicks: () => clicks, hideReceipt: () => { waitAfterClick = true; }, revealReceipt: (id: string) => {
    receipts.add(id);
    for (const listener of listeners) listener("document");
  } };
}

const origin = "https://app.example.com";
const receipt = { origin, selector: "#receipt" };
const base = { projectId: "project", accountId: "profile", entryUrl: origin, name: "Shipment website" };
const context = (machine: BusinessUnit, requestId: string) => ({
  machine, requestId, caller: { unitId: "caller", unitRunId: "attempt", runId: "run", businessSystemId: "system" }, active: async () => true,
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
    const browser = new BrowserMachineRuntime(store.db, page.browser);
    const runtime = new AuthoredMachineRuntime({ provider: () => { throw Error("The browser path does not launch Bun inside a container"); },
      prepareSources: async () => undefined, state: asyncAuthoredMachineState(store.db), browser });
    const call = operatorMachines(runtime, store, unit, { id: "shipping-attempt", runId: "shipping-run", unitId: unit.id, status: "running",
      inputs: [], outputs: [], createdAt: unit.createdAt, updatedAt: unit.updatedAt }, "owner", () => true, () => {})!;
    const bind = (id: string, kind: string, resource: string) => store.db.query(`INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,?,?,?,?)`)
      .run(id, kind, kind, resource, unit.updatedAt);
    await bind(machine.id, "browser_account", "profile");
    expect(await call("machine.list", {}, "list-without-grant")).toMatchObject({ items: [] });
    await expect(call("machine.call", { machineId: machine.id }, "call-without-grant")).rejects.toHaveProperty("code", "BROWSER_MACHINE_ACCESS_ENDED");
    await bind(unit.id, "machine", machine.id);
    expect(await call("machine.list", {}, "list-with-grants")).toMatchObject({ items: [{ id: machine.id, kind: "browser" }] });
    expect(await call("machine.call", { machineId: machine.id, requestId: "shipment" }, "call-with-grants")).toMatchObject({ status: "needs_agent" });
    await store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=? AND kind='browser_account'").run(unit.updatedAt, machine.id);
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
    const call = operatorMachines(authored, store, unit, { id: "resumed-attempt", runId: "resumed-run", unitId: unit.id, status: "running",
      inputs: [], outputs: [], createdAt: unit.createdAt, updatedAt: unit.updatedAt }, "owner", () => owned, () => {})!;
    expect(await call("browser.session.list", {}, "before-grant")).toMatchObject({ items: [] });
    store.db.query(`INSERT INTO business_resource_grants (unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,'SHIPMENTS','browser_account','profile',?)`)
      .run(unit.id, unit.updatedAt);
    expect(await call("browser.session.list", {}, "after-grant")).toMatchObject({ items: [{ id: "approved", name: "SHIPMENTS", origin }] });
    for (const id of ["unverified", "belongs-to-other"]) {
      await expect(call("browser.session.observe", { sessionId: id }, "wrong-ticket")).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    }
    expect(await call("browser.session.observe", { sessionId: "approved", accountId: "profile", tabId: "unrelated-tab" }, "observe"))
      .toMatchObject({ page: { url: origin + "/business" } });
    await call("browser.session.step", { sessionId: "approved", action: { type: "click", selector: "#confirm" } }, "click");
    expect(page.clicks()).toBe(1);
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
    page.browser.watchLogin = async (_,id) => {
      if (id !== "restored-tab") return;
      waitedForMarker = true;
      setTimeout(() => page.revealReceipt(id),25);
    };
    expect(await call("browser.session.observe", { sessionId: "approved" }, "recovered"))
      .toMatchObject({page:{url:origin+"/business",title:"Verified"}});
    expect(waitedForMarker).toBe(true);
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
    await expect(call("browser.session.observe",{sessionId})).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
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
