import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBrowserMarker, executeHostBrowser } from "../src/host-browser";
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
if (testChrome) {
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
