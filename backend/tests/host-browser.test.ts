// @external-acceptance-file
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvedBrowser, checkBrowserMarker, executeHostBrowser } from "../src/host-browser";
import { runBrowserRule } from "../src/host-browser-action";
import { loginBrowser } from "../src/host-browser-login";
import { OwnerResources } from "../src/owner-resources";
import { AsyncBusinessStore } from "../src/async-db";
import { AuthoredMachineRuntime, asyncAuthoredMachineState } from "../src/authored-machine";
import { LocalProvider } from "../src/legacy/sandbox";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { reviewEffect } from "../src/effect-review";
import { recordExecutionHistory } from "../src/production-lineage";
import { operatorMachines } from "../src/operator-machines";
import type { HostHandler } from "../src/host-service";
import { ManagedBrowser } from "../src/managed-browser";
import { hostResult } from "../src/host-service";
import { canonicalBytes } from "../src/legacy/foundation";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { LocalBlobProvider } from "../src/providers";
import { ExecutionPlane } from "../src/execution-plane";
import { ExecutionNode } from "../src/execution-node";
import { viewerWebSocket } from "../src/browser-socket";

test("host browser checks require owner approval and allow neither arbitrary targets nor page data in results",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-node-check-"));
  try {
    const ctx={root,hostId:"host-1",scope:"studio",resourceId:"browser:shop"};
    const config={hostId:ctx.hostId,scope:ctx.scope,accountId:"shop",target:"https://example.test/home",
      marker:{selector:"#owner",text:"Synthetic owner"}};
    const allow=(changes:object={})=>writeFile(join(root,"browser.json"),JSON.stringify({[ctx.resourceId]:{...config,...changes}}));
    const run=(extra:object={},context=ctx)=>executeHostBrowser({operation:"browser.check",...extra},new AbortController().signal,context);
    await expect(run()).rejects.toHaveProperty("code","HOST_BROWSER_FORBIDDEN");
    await allow();
    expect(await run()).toEqual({state:"missing"});
    for(const changes of [{hostId:"other"},{scope:"other"},{resourceId:"browser:other"}])
      await expect(run({},{...ctx,...changes})).rejects.toHaveProperty("code","HOST_BROWSER_FORBIDDEN");
    for(const extra of [{target:config.target},{operation:"browser.navigate"},{accountId:"shop"},{marker:config.marker}])
      await expect(run(extra)).rejects.toHaveProperty("code","HOST_BROWSER_FORBIDDEN");
    for(const changes of [{target:"http://example.test/"},{target:"https://127.0.0.1/"},{target:"https://example.test/home?ref=test"},
      {target:"https://example.test/home#approved"},{marker:{selector:"*",text:"all"}},{marker:{selector:"#owner"}}]) {
      await allow(changes);
      await expect(run()).rejects.toHaveProperty("code","HOST_BROWSER_FORBIDDEN");
    }
    const abort=new AbortController();abort.abort();
    await expect(executeHostBrowser({operation:"browser.check"},abort.signal,ctx)).rejects.toThrow();
    const op={service:"browser" as const,kind:"host" as const,resourceId:ctx.resourceId,grantVersion:1,ownerVersion:"synthetic"};
    expect(hostResult(op,canonicalBytes({state:"verified"}))).toEqual({state:"verified"});
    expect(()=>hostResult(op,canonicalBytes({state:"verified",title:"synthetic"}))).toThrow();
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});

const testChrome = process.env.MAO_ACCEPTANCE_CHROME ?? process.env.MAO_TEST_CHROME;

test("browser-login resolves only a local enrolled target, withdraws the profile and rotates owner consent",{timeout:30_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-owner-login-"));
  try {
    const hostId="host-1",resourceId="browser:operator:reporter:verify:owner";
    const row={hostId,scope:"studio",enabled:true,accountId:"shop",target:"https://example.test/dashboard",
      marker:{selector:"#owner",text:"Synthetic"}};
    await writeFile(join(root,"identity.json"),JSON.stringify({hostId}));
    await writeFile(join(root,"browser.json"),JSON.stringify({[resourceId]:row}));
    const resources=new OwnerResources(root,hostId,"test-only",{browser:executeHostBrowser});
    const owner=async()=>(await resources.report())[0]?.ownerVersion;
    const before=await owner();
    let opened=0;
    const login=(id:string)=>loginBrowser(root,id,new AbortController().signal,async(profile,target)=>{
      opened++;
      expect(profile.endsWith(join("browser","profiles",createHash("sha256").update("shop").digest("hex")))).toBe(true);
      expect(target).toBe(row.target);
      expect(await resources.report()).toEqual([]);
    });
    await expect(login("https://other.test/")).rejects.toThrow();
    await expect(login("unapproved")).rejects.toThrow();
    await login(resourceId);
    expect(new ManagedBrowser({root:join(root,"browser")}).hasAccount("shop")).toBe(true);
    const first=await owner();
    expect(first).toBeDefined();
    expect(first).not.toBe(before);
    await login(resourceId);
    expect(await owner()).not.toBe(first);
    expect(opened).toBe(2);
    await writeFile(join(root,"identity.json"),JSON.stringify({hostId:"another"}));
    await expect(login(resourceId)).rejects.toThrow();
    const command=Bun.spawn([process.execPath,"--no-env-file",join(import.meta.dir,"../../tools/execution-node.ts"),"browser-login",resourceId],
      {env:{...process.env,MAO_NODE_ROOT:root},stdout:"pipe",stderr:"pipe"});
    expect(await command.exited).toBe(1);
    const output=await new Response(command.stderr).text();
    expect(output).not.toContain(row.target);
    expect(output).not.toContain("shop");
  }finally{await rm(root,{recursive:true,force:true,maxRetries:3});}
});

async function delegatedBrowser(handler:HostHandler,accountId:string,run:(fixture:{
  invoke:(args:Record<string,unknown>)=>Promise<unknown>;plane:ExecutionPlane;db:AsyncProviderStateDatabase;blob:LocalBlobProvider;
  resourceId:string;revoke:()=>Promise<void>;changeOwner:()=>Promise<void>;
})=>Promise<void>) {
  const root=await mkdtemp(join(tmpdir(),"mao-browser-delegated-"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const commands=new CommandLedger(db);
  const blob=new LocalBlobProvider(join(root,"cas"));
  const plane=new ExecutionPlane({db,blob,commands,root:join(root,"control"),mode:"distributed",authorityEpoch:tx=>commands.authority(tx),
    recordProgress:recordExecutionHistory,recordReceipt:recordExecutionHistory});
  const server=Bun.serve({hostname:"127.0.0.1",port:0,websocket:viewerWebSocket,async fetch(request,listener){
    if(new URL(request.url).pathname==="/api/node/v1/socket")return plane.upgrade(request,listener);
    return plane.node(request);
  }});
  const node=new ExecutionNode({root:join(root,"worker"),address:server.url.origin,services:{browser:handler}});
  try {
    const store=await AsyncBusinessStore.open(db);
    await new ResourceManager(commands,blob).open();
    await plane.start();
    const now="2026-01-02T00:00:00.000Z";
    await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES ('studio','Reports','active',?,?)").run(now,now);
    await db.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,status,metadata,created_at,updated_at) VALUES ('reporter','studio','p','operator','Reporter','ready','{}',?,?)").run(now,now);
    await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES ('run','studio','running','manual',?,?)").run(now,now);
    await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,session_id,created_at,updated_at) VALUES ('unit-run','run','reporter','running',1,'synthetic-claim',?,?)").run(now,now);
    await db.query("INSERT INTO management_releases(run_id,business_id,release_id,manifest,created_at) VALUES ('run','studio','release','{}',?)").run(now);
    const unit=(await store.getBusinessUnit("reporter"))!;
    const attempt=(await store.getUnitRun("run","unit-run"))!;
    const {hostId}=await node.pair((await plane.ledger.invite()).invitation);
    await plane.ledger.hostAction(hostId,"approve");
    const scope="studio",resourceId="browser:operator:reporter:submit:report";
    const row={hostId,scope,enabled:true,accountId,target:"https://example.test/dashboard",marker:{selector:"#owner",text:"Synthetic"},
      submit:{button:{selector:"#send",text:"Send"},post:"https://example.test/report",confirmed:{selector:"#done",text:"Accepted"}}};
    const file=join(root,"worker","browser.json");
    const changeOwner=()=>writeFile(file,JSON.stringify({[resourceId]:{...row,enabled:false}}));
    await writeFile(file,JSON.stringify({[resourceId]:row}));
    await node.start();
    const host=(await plane.ledger.hosts()).find(h=>h.hostId===hostId)!;
    const [offer]=host.capability.ownerResources!;
    expect(offer.action).toBe("browser.operator");
    expect(JSON.stringify(offer)).not.toContain("example.test");
    const grant={hostId,scope,resourceId,ownerVersion:offer.ownerVersion,kind:"browser",expiresAt:Date.now()+120000};
    await expect(plane.ledger.bind({...grant,action:"browser.check"})).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    await plane.ledger.bind({...grant,action:"browser.operator"});
    const runtime=new AuthoredMachineRuntime({provider:()=>new LocalProvider(),execution:async()=>plane,state:asyncAuthoredMachineState(db),
      prepareSources:async()=>{throw new Error("unexpected local execution");}});
    const calls=operatorMachines(runtime,store,unit,attempt,"synthetic-claim",()=>true,()=>{})!;
    const invoke=(args:Record<string,unknown>)=>calls("browser.operator",args,"envelope");
    await run({invoke,plane,db,blob,resourceId,changeOwner,revoke:async()=>{await plane.ledger.revoke(resourceId);}});
  }finally{
    await node.close();await server.stop(true);await plane.close();await db.close();
    await rm(root,{recursive:true,force:true,maxRetries:3});
  }
}

test("browser operator actions require exact owner and unit grants and never resend uncertain writes",{timeout:45_000},async()=>{
  let submitted=0,changed:undefined|(()=>Promise<void>);
  await delegatedBrowser(async(input,_signal,context)=>{
    expect(input).toEqual({operation:"browser.operator"});
    await changed?.();
    await context.authorize!();
    if(++submitted===2)throw Error("interrupted after submission");
    return {state:"confirmed"};
  },"synthetic-account",async({invoke,plane,db,blob,resourceId,changeOwner,revoke})=>{
    const args={type:"submit",name:"report",requestId:"order-01"};
    for(const extra of [{target:"https://example.test/"},{selector:"#button"},{script:"noop"},{unitId:"other"},{text:"data"},{requestId:""}])
      await expect(invoke({...args,...extra})).rejects.toHaveProperty("code","CTL_REQUEST_INVALID");
    await expect(invoke({...args,name:"unknown"})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(plane.invoke({service:{service:"browser"},scope:"studio",resourceId,requestId:"unauthorized",
      payload:{operation:"browser.operator"}})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(submitted).toBe(0);
    expect(await invoke(args)).toMatchObject({state:"confirmed",replayed:false});
    expect(await invoke(args)).toMatchObject({state:"confirmed",replayed:true});
    const lost={...args,requestId:"order-02"};
    await expect(invoke(lost)).rejects.toHaveProperty("code","HOST_SERVICE_INCOMPLETE");
    await expect(invoke(lost)).rejects.toHaveProperty("code","HOST_SERVICE_INCOMPLETE");
    await expect(invoke({...lost,requestId:"replacement"})).rejects.toHaveProperty("code","HOST_SERVICE_INCOMPLETE");
    expect(submitted).toBe(2);
    const effects=await db.query("SELECT state FROM management_effects ORDER BY state").all();
    expect(effects).toEqual([{state:"confirmed"},{state:"uncertain"}]);
    const tasks=await plane.ledger.tasks();
    expect(tasks).toHaveLength(2);
    for(const secret of ["synthetic-claim","synthetic-account","example.test","order-01"])expect(JSON.stringify(tasks)).not.toContain(secret);
    await db.query("UPDATE unit_runs SET session_id='other' WHERE id='unit-run'").run();
    await expect(invoke(args)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await db.query("UPDATE unit_runs SET session_id='synthetic-claim' WHERE id='unit-run'").run();
    const uncertain=(await db.query<{effect_id:string;spec_hash:string;fence:number}>("SELECT * FROM management_effects WHERE state='uncertain'").get())!;
    const review={target:resourceId,requestId:"review-01",state:"confirmed",specHash:uncertain.spec_hash,fence:uncertain.fence,
      evidence:{reference:"synthetic report 02",conclusion:"received"}};
    const resolve=(extra:object={})=>reviewEffect(plane.commands!,blob,uncertain.effect_id,{...review,...extra});
    await expect(resolve({fence:99})).rejects.toHaveProperty("code","MANAGEMENT_EFFECT_MISMATCH");
    await expect(resolve({evidence:{}})).rejects.toHaveProperty("code","MANAGEMENT_EVIDENCE_REQUIRED");
    const reviewed=(await resolve()).result;
    expect(reviewed.state).toBe("confirmed");
    expect((await resolve()).replay).toBe(true);
    const edges=await db.query("SELECT source_id,target_id,relation FROM management_lineage").all();
    for(const task of tasks){
      const op=task.spec.operation;
      if(op.kind!=="host"||op.service!=="browser"||!op.effect)throw Error("Expected a browser submission");
      const effect="effect:"+op.effect.effectId;
      const linked=(from:string,to:string,via:string)=>edges.some(row=>row.source_id===from&&row.target_id===to&&row.relation===via);
      expect(linked("unit-run:unit-run",effect,"authorized")).toBe(true);
      expect(linked("task:"+task.spec.taskId,effect,"dispatched")).toBe(true);
      if(task.result)expect(linked(effect,"cas://"+task.result,"receipt")).toBe(true);
      else expect(linked(effect,reviewed.evidenceRef,"reviewed")).toBe(true);
    }
    expect(await invoke(lost)).toMatchObject({state:"confirmed",replayed:true});
    changed=changeOwner;
    await expect(invoke({...args,requestId:"order-03"})).rejects.toThrow();
    expect(submitted).toBe(2);
    await revoke();
    await expect(invoke(args)).rejects.toHaveProperty("code","EXECUTION_FENCED");
  });
});

test("browser owner rules reject arbitrary targets, scripts and cross-origin form destinations",()=>{
  const context={root:"unused",hostId:"host",scope:"studio",resourceId:"browser:operator:reporter:submit:report"};
  const row={hostId:"host",scope:"studio",enabled:true,accountId:"test",target:"https://example.test/home",
    marker:{selector:"#owner",text:"Synthetic"},submit:{button:{selector:"#submit",text:"Send"},
      post:"https://example.test/report",confirmed:{selector:"#done",text:"Accepted"}}};
  expect(approvedBrowser(row,context)).toHaveProperty("submit");
  for(const changes of [{enabled:false},{script:"code"},{target:"http://127.0.0.1/"},{target:"https://example.test/path?redirect"},
    {submit:{...row.submit,post:"https://other.test/" }},{submit:{...row.submit,button:{selector:"button",text:"Any"}}}])
    expect(()=>approvedBrowser({...row,...changes},context)).toThrow();
  expect(()=>approvedBrowser(row,{...context,resourceId:"browser:operator:reporter:verify:report"})).toThrow();
});

if (testChrome) {
  test("an isolated Chrome profile submits one authorized same-origin form through the Operator channel",{timeout:90_000},async()=>{
    const root=await mkdtemp(join(tmpdir(),"mao-browser-owner-"));
    let writes=0,forbidden=0;
    const site=Bun.serve({hostname:"127.0.0.1",port:0,fetch(req){
      const path=new URL(req.url).pathname;
      const headers={"Content-Type":"text/html"};
      if(path==="/login")return new Response("<div id='ready'>Ready</div>",{headers:{...headers,
        "Set-Cookie":"synthetic=isolated; HttpOnly; Path=/; Max-Age=600; SameSite=Lax"}});
      if(path==="/forbidden"){forbidden++;return new Response(null,{status:403});}
      if(path==="/redirect")return Response.redirect(new URL("/forbidden",req.url).href,302);
      if(!req.headers.get("cookie")?.includes("synthetic=isolated"))return new Response(null,{status:401});
      if(path==="/dashboard"&&req.method==="GET")return new Response([
        '<!doctype html><div id="owner">Synthetic</div>',
        '<form action="/report" method="post"><button id="send">Send</button></form>',
        '<img src="/forbidden"><script>fetch("/forbidden")</script>',
      ].join(""),{headers});
      if(path==="/report"&&req.method==="POST") {
        writes++;
        return new Response('<div id="done">Accepted</div>',{headers});
      }
      return new Response(null,{status:404});
    }});
    const chrome=new ManagedBrowser({root,executable:testChrome,allowLoopback:true});
    try {
      chrome.setEnabled(true);
      for(let i=0;i<250&&chrome.status().state!=="ready"&&chrome.status().state!=="failed";i++)
        await new Promise(resolve=>setTimeout(resolve,100));
      expect(chrome.status().state).toBe("ready");
      const {id}=chrome.createAccount({name:"Synthetic"});
      const tab=await chrome.openTab(id,site.url.origin+"/login");
      const lease=await chrome.claim(id,tab.id,{kind:"agent",id:"fixture",origins:[site.url.origin]});
      await chrome.perform(id,tab.id,lease.token,{type:"waitFor",selector:"#ready"});
      chrome.release(id,tab.id,lease.token);
      await chrome.close();
      const profile=join(root,"profiles",createHash("sha256").update(id).digest("hex"));
      const verify=(path:string)=>runBrowserRule(profile,testChrome,{accountId:id,target:site.url.origin+path,
        marker:{selector:"#owner",text:"Synthetic"}},new AbortController().signal,async()=>{});
      expect(await verify("/dashboard")).toEqual({state:"verified"});
      await expect(verify("/redirect")).rejects.toThrow();
      expect(forbidden).toBe(0);
      // The production parser forbids loopback. Map this synthetic rule at the
      // worker boundary and exercise the same Chrome process and request guard.
      await delegatedBrowser(async (payload,signal,ctx)=>{
        expect(payload).toEqual({operation:"browser.operator"});
        return runBrowserRule(profile,testChrome,{accountId:id,target:site.url.origin+"/dashboard",
          marker:{selector:"#owner",text:"Synthetic"},submit:{button:{selector:"#send",text:"Send"},
            post:site.url.origin+"/report",confirmed:{selector:"#done",text:"Accepted"}}},signal,ctx.authorize!);
      },id,async({invoke,plane,db})=>{
        const args={type:"submit",name:"report",requestId:"publish-001"};
        expect(await invoke(args)).toMatchObject({state:"confirmed",replayed:false});
        expect(await invoke(args)).toMatchObject({state:"confirmed",replayed:true});
        expect(writes).toBe(1);
        expect(forbidden).toBe(0);
        const effects=await db.query("SELECT * FROM management_effects").all();
        expect(effects).toHaveLength(1);
        expect(effects[0].state).toBe("confirmed");
        expect(effects[0].operation).toBe("browser.operator.submit");
        expect(effects[0].target_id).toBe("browser:operator:reporter:submit:report");
        expect(effects[0].result_ref).toBe((await plane.ledger.tasks())[0].spec.taskId);
        const evidence=JSON.stringify([effects,await plane.ledger.tasks()]);
        for(const text of [id,site.url.origin,"synthetic=isolated","#send","/dashboard"])expect(evidence).not.toContain(text);
      });
    } finally {await chrome.close();await site.stop(true);await rm(root,{recursive:true,force:true,maxRetries:3});}
  });

  test("real managed Chrome verifies the exact visible owner marker and rejects URL variants on a synthetic page", {timeout:60_000},async()=>{
    const root=await mkdtemp(join(tmpdir(),"mao-check-chrome-"));
    const site=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){
      return new Response('<!doctype html><title>Never return this</title><div id="owner">Synthetic owner</div>',{headers:{"Content-Type":"text/html"}});
    }});
    const chrome=new ManagedBrowser({root,executable:testChrome,allowLoopback:true});
    try {
      chrome.setEnabled(true);
      for(let i=0;i<250&&chrome.status().state!=="ready"&&chrome.status().state!=="failed";i++) {
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      expect(chrome.status().state).toBe("ready");
      const {id}=chrome.createAccount({name:"Synthetic"});
      const target=site.url.origin+"/home",signal=new AbortController().signal;
      const check=(tab:string,text="Synthetic owner")=>checkBrowserMarker(chrome,id,tab,target,{selector:"#owner",text},signal);
      const tab=await chrome.openTab(id,target);
      let status=await check(tab.id);
      for(let i=0;i<30&&status.state!=="verified";i++) {
        await new Promise(resolve=>setTimeout(resolve,100));
        status=await check(tab.id);
      }
      expect(status).toEqual({state:"verified"});
      expect(await check(tab.id,"Synthetic")).toEqual({state:"unknown"});
      for(const suffix of ["/child","?x=1","#alternate"]) {
        const other=await chrome.openTab(id,target+suffix);
        const lease=await chrome.claim(id,other.id,{kind:"agent",id:"test",origins:[site.url.origin]});
        await chrome.perform(id,other.id,lease.token,{type:"waitFor",selector:"#owner"});
        chrome.release(id,other.id,lease.token);
        expect(await check(other.id)).toEqual({state:"unknown"});
      }
    } finally {await chrome.close();await site.stop(true);await rm(root,{recursive:true,force:true,maxRetries:3});}
  });
}

test("a browser health request crosses the node channel without disclosing the local account or target", {timeout:30_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-browser-check-node-"));
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const blob=new LocalBlobProvider(join(root,"cas"));
  const plane=new ExecutionPlane({db,blob,root:join(root,"control"),mode:"distributed"});
  const server=Bun.serve({hostname:"127.0.0.1",port:0,websocket:viewerWebSocket,async fetch(request,listener){
    if(new URL(request.url).pathname==="/api/node/v1/socket") return plane.upgrade(request,listener);
    return plane.node(request);
  }});
  const node=new ExecutionNode({root:join(root,"worker"),address:server.url.origin});
  let active:ExecutionNode|undefined;
  try {
    await plane.start();
    const {hostId}=await node.pair((await plane.ledger.invite()).invitation);
    await plane.ledger.hostAction(hostId,"approve");
    const resourceId="browser:shop",scope="studio";
    await writeFile(join(root,"worker","browser.json"),JSON.stringify({[resourceId]:{hostId,scope,accountId:"own-account",
      target:"https://example.test/approved",marker:{selector:"#owner",text:"Synthetic owner"}}}));
    active=new ExecutionNode({root:join(root,"worker"),address:server.url.origin});
    const owner=await active.start();
    const host=(await plane.ledger.hosts()).find(h=>h.hostId===hostId)!;
    const [{ownerVersion}]=host.capability.ownerResources!;
    await expect(plane.ledger.heartbeat(owner,{...host.capability,ownerResources:[]},
      {sequence:1,signature:"unsigned"})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    const grant=await plane.ledger.bind({hostId,scope,resourceId,ownerVersion,action:"browser.check",kind:"browser",expiresAt:Date.now()+60000});
    const check=(extra:object={})=>plane.admin(new Request(new URL("/api/v1/resource-bindings/browser:shop/check",server.url),{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({scope,expectedVersion:grant.version,requestId:"check",...extra})}));
    expect((await check({target:"https://example.test"}))?.ok).toBe(false);
    const result=await check();
    expect(result?.status).toBe(200);
    expect(await result?.json()).toEqual({state:"missing"});
    const [task]=await plane.ledger.tasks();
    expect(JSON.stringify(task)).not.toContain("own-account");
    expect(JSON.parse(new TextDecoder().decode(await blob.get(task.spec.inputs[0])))).toEqual({operation:"browser.check"});
    expect(JSON.parse(new TextDecoder().decode(await blob.get(task.result!)))).toEqual({state:"missing"});
    await writeFile(join(root,"worker","browser.json"),JSON.stringify({[resourceId]:{hostId,scope,accountId:"different-account",
      target:"https://example.test/approved",marker:{selector:"#owner",text:"Different owner"}}}));
    const deadline=performance.now()+20000;
    while(performance.now()<deadline&&!(await plane.ledger.bindings())[0].revoked)
      await new Promise(resolve=>setTimeout(resolve,200));
    const [revoked]=await plane.ledger.bindings();
    expect(revoked).toMatchObject({revoked:true,version:grant.version+1});
    expect((await check())?.ok).toBe(false);
    const updated=(await plane.ledger.hosts()).find(h=>h.hostId===hostId)!;
    const replacement=updated.capability.ownerResources![0];
    expect(replacement.ownerVersion).not.toEqual(ownerVersion);
    expect(JSON.stringify(updated)).not.toContain("different-account");
    await expect(plane.ledger.bind({...grant,expectedVersion:revoked.version})).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    const renewed=await plane.ledger.bind({...grant,...replacement,expectedVersion:revoked.version});
    expect(renewed.revoked).toBe(false);
    await plane.ledger.revoke(resourceId,renewed.version);
    expect((await check({expectedVersion:renewed.version}))?.ok).toBe(false);
  } finally {
    await active?.close();await node.close();await server.stop(true);
    await plane.close();await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});
  }
});
