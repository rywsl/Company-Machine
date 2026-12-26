import { expect, test } from "bun:test";
import { DesktopSharingHub, RemoteDesktop, remoteDesktopHttpCall } from "../src/desktop-sharing";
import type { BrowserInput } from "../src/managed-browser";
import type { DesktopControl, DesktopFrame, DesktopTab } from "../src/crossdesk-local";
import { WorkbenchViewer } from "../src/browser-socket";
import type { ManagedBrowser } from "../src/managed-browser";
import type { BrowserAuthorizations } from "../src/browser-authorization";

function fake(id:string):DesktopControl {
  let mode="watch", token:string|undefined, frame=0, listener=()=>{};
  const tab:DesktopTab={accountId:"::mao-desktop",id,title:id,url:"",desktop:true};
  const image=():DesktopFrame=>({width:1,height:1,frame:++frame,pixels:new Uint8Array([1,2,3,0]),generation:id});
  return {
    onChange(callback){listener=callback;}, status:()=>mode, tab:()=>mode==="off"?undefined:tab,
    tabs:()=>[tab], matches:(account,current)=>account===tab.accountId&&current===tab.id,
    controlStatus:()=>token?"human":"free", frame:async()=>image(), checkHumanControl:(a,t,v)=>{
      if(a!==tab.accountId||t!==tab.id||v!==token)throw Error("stale");
    }, claim:async(a,t,current)=>{if(!await current())throw Error("inactive");token="token-"+id;mode="paused";listener();return {token};},
    renew(a,t,v){if(v!==token)throw Error("stale");}, finishControl:async(a,t,v,kind,current)=>{
      if(v!==token)throw Error("stale"); token=undefined; if(kind==="handback"&&current&&await current())mode="watch"; listener();
    }, input:async(a,t,v,input,current)=>{if(v!==token||!await current())throw Error("stale");return input;},
    enable:async()=>{mode="watch";listener();}, disable:async()=>{mode="off";listener();},
  };
}

test("desktop sharing hub exposes every registered desktop and routes explicit takeover by target", async()=>{
  const hub=new DesktopSharingHub();
  const first=fake("win");
  const second=fake("mac");
  hub.add({id:"node-a",nodeId:"A",machineId:"machine.win",desktop:first});
  hub.add({id:"node-b",nodeId:"B",machineId:"machine.mac",desktop:second});
  expect(hub.tabs().map(item=>item.id)).toEqual(["win","mac"]);
  const current=async()=>true;
  const lease=await hub.claim("::mao-desktop","mac",current);
  expect(hub.controlStatus("::mao-desktop","mac")).toBe("human");
  await hub.input("::mao-desktop","mac",lease.token,{type:"text",text:"ok"} as BrowserInput,current);
  await hub.finishControl("::mao-desktop","mac",lease.token,"handback",current);
  expect(hub.controlStatus("::mao-desktop","mac")).toBe("free");
  expect(hub.matches("::mao-desktop","win")).toBe(true);
  await hub.disable();
  expect(hub.tabs()).toEqual([]);
});

test("a stale clustered desktop target cannot fall back to another selected desktop", async () => {
  const hub = new DesktopSharingHub();
  hub.add({ id: "node-a", nodeId: "A", machineId: "machine.win", desktop: fake("win") });
  hub.add({ id: "node-b", nodeId: "B", machineId: "machine.mac", desktop: fake("mac") });
  await expect(hub.frame()).resolves.toMatchObject({ generation: "win" });
  await expect(hub.frame().then(() => hub.controlStatus("::mao-desktop", "stale"))).resolves.toBe("free");
  await expect(hub.claim("::mao-desktop", "stale", async () => true)).rejects.toThrow("桌面目标不存在");
  await expect(hub.finishControl("::mao-desktop", "stale", "token", "handback", async () => true)).rejects.toThrow("桌面目标不存在");
});

test("remote desktop adapter keeps viewing passive and requires a fresh explicit lease for input", async()=>{
  const calls:Record<string,unknown>[]=[];
  const remote=new RemoteDesktop(async request=>{
    calls.push(request);
    if(request.op==="bind")return {generation:"remote-g1"};
    if(request.op==="capture")return {generation:"remote-g1",width:1,height:1,frame:1,pixels:Buffer.from([4,5,6,0]).toString("base64")};
    if(request.op==="takeover")return {token:"human-1"};
    return {};
  },{accountId:"::mao-desktop",surfaceId:"desktop.mac",title:"macOS",platform:"darwin"});
  await remote.enable();
  const tab=remote.tab()!;
  expect(calls.map(item=>item.op)).toEqual(["bind","capture"]);
  await expect(remote.input(tab.accountId,tab.id,"wrong",{type:"text",text:"x"} as BrowserInput,async()=>true)).rejects.toThrow();
  const lease=await remote.claim(tab.accountId,tab.id,async()=>true);
  await remote.input(tab.accountId,tab.id,lease.token,{type:"text",text:"x"} as BrowserInput,async()=>true);
  await remote.finishControl(tab.accountId,tab.id,lease.token,"handback",async()=>true);
  expect(calls.map(item=>item.op)).toEqual(["bind","capture","takeover","input","handback","capture"]);
});

test("desktop relay exposes only the registered target and preserves frame fencing", async()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"node-a",nodeId:"A",machineId:"machine.win",desktop:fake("win")});
  const bound=await hub.relay({desktopId:"node-a",op:"bind"});
  expect(bound).toMatchObject({generation:"win",surfaceId:"node-a"});
  const capture=await hub.relay({desktopId:"node-a",op:"capture",generation:"win"});
  expect(capture).toMatchObject({width:1,height:1,frame:1});
  const lease=await hub.relay({desktopId:"node-a",op:"takeover",generation:"win"}) as {token:string};
  await hub.relay({desktopId:"node-a",op:"input",generation:"win",token:lease.token,frame:2,value:{type:"text",text:"ok"}});
  await expect(hub.relay({desktopId:"missing",op:"bind"})).rejects.toThrow();
  await expect(hub.relay({desktopId:"node-a",op:"capture",generation:"old"})).rejects.toThrow();
});

test("desktop relay rejects an old clustered connection epoch after gateway replacement", async()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"node-a",nodeId:"A",machineId:"machine.win",surfaceId:"desktop.win",connectionEpoch:2,desktop:fake("win")});
  const bound=await hub.relay({desktopId:"node-a",op:"bind"});
  expect(bound).toMatchObject({connectionEpoch:2});
  await expect(hub.relay({desktopId:"node-a",op:"capture",generation:"win",connectionEpoch:1})).rejects.toThrow("连接代次");
  await expect(hub.relay({desktopId:"node-a",op:"capture",generation:"win",connectionEpoch:2})).resolves.toMatchObject({generation:"win"});
});

test("remote HTTP desktop calls reject unsafe endpoints and bind the bearer token", async()=>{
  const seen:Request[]=[];
  const call=remoteDesktopHttpCall("https://node.example.invalid/api/v1/browser/desktop/relay","secret",async(input,init)=>{
    seen.push(new Request(input,init));
    return Response.json({generation:"g"});
  });
  await expect(call({op:"bind",desktopId:"node-a"})).resolves.toEqual({generation:"g"});
  expect(seen[0]!.headers.get("authorization")).toBe("Bearer secret");
  await expect(Promise.resolve().then(()=>remoteDesktopHttpCall("http://node.example.invalid/relay","secret"))).rejects.toThrow();
});

test("hub can register a remote desktop without connecting before it is enabled",()=>{
  const hub=new DesktopSharingHub();
  const remote=hub.addRemote({id:"node-a",nodeId:"A",machineId:"machine.mac",endpoint:"https://node.example.invalid/api/v1/browser/desktop/relay",
    token:"short-lived",platform:"darwin",title:"macOS"});
  expect(remote.status()).toBe("off");
  expect(hub.list().map(item=>[item.id,item.nodeId,item.machineId])).toEqual([["node-a","A","machine.mac"]]);
});

test("hub reconciles trusted desktop projections without removing the local desktop",()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"local",desktop:fake("local")});
  const endpoint="https://node.example.invalid/api/v1/browser/desktop/relay";
  const first=hub.syncRemotes([{id:"node-a",nodeId:"A",machineId:"machine.win",surfaceId:"desktop.win",endpoint,token:"secret-a",platform:"win32",title:"Windows"}]);
  expect(first).toMatchObject({added:["node-a"],updated:[],removed:[],failed:[]});
  expect(hub.list().map(item=>item.id)).toEqual(["local","node-a"]);
  expect(hub.syncRemotes([{id:"node-a",nodeId:"A",machineId:"machine.win",surfaceId:"desktop.win",endpoint,token:"secret-b",platform:"win32",title:"Windows"}])).toMatchObject({updated:["node-a"]});
  expect(hub.syncRemotes([])).toMatchObject({removed:["node-a"]});
  expect(hub.list().map(item=>item.id)).toEqual(["local"]);
});

test("hub clears projected desktops when the authenticated cluster source is unavailable",async()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"local",desktop:fake("local")});
  expect(hub.clearProjectedRemotes()).toEqual([]);
  const synced=hub.syncRemotes([{id:"remote",nodeId:"N",machineId:"machine.remote",surfaceId:"desktop.remote",endpoint:"https://node.example.invalid/relay",token:"secret",platform:"linux"}]);
  expect(synced.added).toEqual(["remote"]);
  expect(hub.clearProjectedRemotes()).toEqual(["remote"]);
  expect(hub.list().map(item=>item.id)).toEqual(["local"]);
  expect(hub.tabs().map(item=>item.id)).toEqual(["local"]);
});

test("hub isolates invalid projection entries while applying healthy entries",()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"local",desktop:fake("local")});
  const result=hub.syncRemotes([
    {id:"bad",nodeId:"B",machineId:"machine.bad",surfaceId:"desktop.bad",endpoint:"http://node.example.invalid/relay",token:"x",platform:"linux",title:"Linux"},
    {id:"good",nodeId:"G",machineId:"machine.good",surfaceId:"desktop.good",endpoint:"https://node.example.invalid/relay",token:"x",platform:"linux",title:"Linux"},
  ]);
  expect(result.added).toEqual(["good"]);
  expect(result.failed.map(item=>item.id)).toEqual(["bad"]);
});

test("remote relay loss retires the target and cannot leave a stale tab visible",async()=>{
  let lost=false;
  const remote=new RemoteDesktop(async request=>{
    if(request.op==="bind")return {generation:"g"};
    if(lost)throw Error("offline");
    return {generation:"g",width:1,height:1,frame:1,pixels:Buffer.from([1,2,3,0]).toString("base64")};
  },{accountId:"::mao-desktop",surfaceId:"desktop.win",title:"Windows",platform:"windows"});
  await remote.enable();
  lost=true;
  await expect(remote.frame()).rejects.toThrow("offline");
  expect(remote.status()).toBe("failed");
  expect(remote.tab()).toBeUndefined();
});

test("remote desktop rejects a frame returned for a replaced generation", async () => {
  const remote = new RemoteDesktop(async request => {
    if (request.op === "bind") return { generation: "g-current" };
    return { generation: "g-old", width: 1, height: 1, frame: 1, pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
  }, { accountId: "::mao-desktop", surfaceId: "desktop.win", title: "Windows", platform: "win32" });
  await expect(remote.enable()).rejects.toThrow("代次");
  expect(remote.status()).toBe("failed");
  expect(remote.tab()).toBeUndefined();
});

test("remote desktop requires the source connection epoch to remain stable", async () => {
  const remote = new RemoteDesktop(async request => {
    if (request.op === "bind") return { generation: "g", connectionEpoch: 2 };
    return { generation: "g", connectionEpoch: 1, width: 1, height: 1, frame: 1, pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
  }, { accountId: "::mao-desktop", surfaceId: "desktop.win", title: "Windows", platform: "win32", connectionEpoch: 2 });
  await expect(remote.enable()).rejects.toThrow("画面代次");
  expect(remote.status()).toBe("failed");
});

test("workbench state publishes all shared desktop tabs while keeping the viewer read-only",async()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"win",desktop:fake("win")});
  hub.add({id:"mac",desktop:fake("mac")});
  const states:any[]=[];
  const chrome={status:()=>({enabled:false,state:"disabled"})} as ManagedBrowser;
  const viewer=new WorkbenchViewer(chrome,{} as BrowserAuthorizations,async()=>new Response(null,{status:404}),()=>{},
    {now:()=>new Date(),monotonic:()=>Date.now()/1000} as any,()=>true,undefined,hub);
  viewer.open({data:{viewer},send(data){if(typeof data==="string")states.push(JSON.parse(data));return 1;},close(){},getBufferedAmount:()=>0});
  viewer.receive(JSON.stringify({type:"watch",workspace:true}));
  await new Promise(resolve=>setTimeout(resolve,10));
  const tabs=states.find(item=>item.type==="state")?.workspace?.tabs;
  expect(tabs.map((item:any)=>item.id)).toEqual(["win","mac"]);
  viewer.close();
});
