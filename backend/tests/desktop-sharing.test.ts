import { expect, test } from "bun:test";
import { DesktopSharingHub, RemoteDesktop, remoteDesktopHttpCall } from "../src/desktop-sharing";
import type { BrowserInput } from "../src/managed-browser";
import { LocalDesktop } from "../src/crossdesk-local";
import type { DesktopControl, DesktopFrame, DesktopTab } from "../src/crossdesk-local";
import { WorkbenchViewer } from "../src/browser-socket";
import type { ManagedBrowser } from "../src/managed-browser";
import type { BrowserAuthorizations } from "../src/browser-authorization";
import { CrossDeskDeviceRegistry } from "../src/crossdesk-device-registry";
import { FakeClock } from "../src/legacy/foundation";
import { CrossDeskApplicationCatalog } from "../src/crossdesk-application-catalog";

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

test("cluster desktop relay exposes only the registered CrossDesk application catalog", async () => {
  const targetHub = new DesktopSharingHub();
  const target = fake("remote");
  target.applicationCatalog = new CrossDeskApplicationCatalog(async (op, args) => {
    if (op === "application.catalog") return {
      applicationId: args.applicationId, generation: "app-v1", revision: "r1",
      tools: [{ name: "editor.inspect", inputSchema: {}, effect: "read" }],
      resources: [{ uri: "memo://editor", name: "Editor state" }],
      prompts: [{ name: "summarize", description: "Summarize" }],
    };
    if (op === "application.resource.read") return { result: { contents: [{ uri: args.uri, text: "remote" }] } };
    if (op === "application.prompt.get") return { result: { messages: [{ role: "user", content: { type: "text", text: String(args.name) } }] } };
    return { result: { structuredContent: { ok: true } } };
  });
  targetHub.add({ id: "remote", nodeId: "N", machineId: "machine.remote", surfaceId: "desktop.remote", desktop: target });
  const source = new RemoteDesktop(request => targetHub.relay(request), {
    accountId: "::mao-desktop", surfaceId: "desktop.remote", title: "Linux", platform: "linux", desktopId: "remote",
  });
  await source.enable();
  const catalog = await source.applicationCatalog.discover("editor");
  expect(catalog).toMatchObject({ applicationId: "editor", generation: "app-v1", revision: "r1" });
  const provider = await source.applicationCatalog.provider("editor");
  await expect(provider.readResource!("memo://editor")).resolves.toMatchObject({ contents: [{ text: "remote" }] });
  await expect(provider.getPrompt!("summarize", {})).resolves.toMatchObject({ messages: [{ role: "user" }] });
  await expect(source.applicationCatalog.discover("../socket")).rejects.toMatchObject({ code: "CROSSDESK_APPLICATION_CATALOG_INVALID" });
  await expect(targetHub.relay({ desktopId: "remote", op: "application.catalog", generation: "wrong", applicationId: "editor" }))
    .rejects.toThrow("代次");
});

test("cluster application calls acquire the target durable agent lease", async () => {
  const clock = new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry = new CrossDeskDeviceRegistry(":memory:", clock);
  try {
    const registration = registry.register(
      registry.issue({ clusterId: "cluster-a", expiresAt: "2026-12-27T00:00:00Z" }).token,
      { platform: "linux", arch: "x64" },
    );
    registry.upsertDesktopProjection(registration.device.deviceId, {
      nodeId: "node-a", machineId: "machine-a", surfaceId: "desktop-a", title: "Linux",
      platform: "linux", endpoint: "https://node.example.invalid/relay", token: "relay-secret",
    });
    const target = fake("linux");
    target.applicationCatalog = new CrossDeskApplicationCatalog(async (op, args) => {
      if (op === "application.catalog") return {
        applicationId: args.applicationId, generation: "app-v1", revision: "r1",
        tools: [{ name: "editor.write", inputSchema: {}, effect: "write" }],
      };
      return { result: { ok: true } };
    });
    const hub = new DesktopSharingHub({ registry });
    hub.add({ id: "target", deviceId: registration.device.deviceId, machineId: "machine-a", surfaceId: "desktop-a", desktop: target });
    const human = registry.acquireDesktopLease(registration.device.deviceId, {
      machineId: "machine-a", surfaceId: "desktop-a", holderId: "human-a", kind: "human",
    });
    await expect(hub.relay({ desktopId: "target", op: "application.call", generation: "linux", applicationId: "editor",
      tool: "editor.write", input: {}, applicationRevision: "r1", applicationGeneration: "app-v1", holderId: "agent-a" }))
      .rejects.toThrow("占用");
    registry.releaseDesktopLease(registration.device.deviceId, {
      machineId: "machine-a", surfaceId: "desktop-a", holderId: "human-a", epoch: human.lease.epoch, token: human.token,
    });
    await expect(hub.relay({ desktopId: "target", op: "application.call", generation: "linux", applicationId: "editor",
      tool: "editor.write", input: {}, applicationRevision: "r1", applicationGeneration: "app-v1", holderId: "agent-a" }))
      .resolves.toMatchObject({ ok: true });
    const next = registry.acquireDesktopLease(registration.device.deviceId, {
      machineId: "machine-a", surfaceId: "desktop-a", holderId: "agent-b", kind: "agent",
    });
    expect(next.lease.holderId).toBe("agent-b");
    registry.releaseDesktopLease(registration.device.deviceId, {
      machineId: "machine-a", surfaceId: "desktop-a", holderId: "agent-b", epoch: next.lease.epoch, token: next.token,
    });
  } finally {
    registry.close();
  }
});

test("Machine-scoped application catalog resolves local and clustered desktops without exposing relay details", async () => {
  const hub = new DesktopSharingHub();
  const target = fake("remote");
  target.applicationCatalog = new CrossDeskApplicationCatalog(async (op, args) => {
    if (op === "application.catalog") return {
      applicationId: args.applicationId, generation: "app-v2", revision: "r2",
      tools: [{ name: "editor.inspect", inputSchema: {}, effect: "read" }],
    };
    return { result: { structuredContent: { ok: true } } };
  });
  hub.add({ id: "remote", nodeId: "N", machineId: "machine.remote", desktop: target });
  const catalog = hub.applicationCatalogForMachine("machine.remote");
  await expect(catalog.discover("editor")).resolves.toMatchObject({ generation: "app-v2", revision: "r2" });
  await expect(hub.applicationProviderForMachine("machine.remote", "editor")).resolves.toMatchObject({
    actions: [{ name: "editor.inspect" }],
  });
  expect(() => hub.applicationCatalogForMachine("machine.unknown")).toThrow("桌面应用 MCP 不可用");
  expect(() => hub.applicationCatalogForMachine("https://relay.invalid")).toThrow("桌面 Machine 标识无效");
});

test("cluster application bindings keep observe and repair input fenced by desktop generation", async () => {
  const targetHub = new DesktopSharingHub();
  const target = fake("remote");
  let dispatched = 0;
  target.applicationBinding = () => ({
    source: () => ({ surfaceId: "desktop.remote", sourceGeneration: "remote", controlDomain: "desktop.remote", authorityEpoch: 0 }),
    observe: async () => ({ input: { width: 1, height: 1, rgb: new Uint8Array([3, 2, 1]) }, sourceSequence: 1, sourceGeneration: "remote", independent: true, elements: [] }),
    open: async () => ({
      read: async () => ({ input: { width: 1, height: 1, rgb: new Uint8Array([3, 2, 1]) }, sourceSequence: 1, sourceGeneration: "remote", independent: true, elements: [] }),
      dispatch: async () => { dispatched++; return true; }, close: async () => {},
    }),
    operate: async <T>(_generation: string, _epoch: number, action: () => Promise<T>) => action(),
  });
  targetHub.add({ id: "remote", nodeId: "N", machineId: "machine.remote", surfaceId: "desktop.remote", desktop: target });
  const remote = new RemoteDesktop(request => targetHub.relay(request), {
    accountId: "::mao-desktop", surfaceId: "desktop.remote", title: "Linux", platform: "linux", desktopId: "remote",
  });
  await remote.enable();
  const binding = remote.applicationBinding();
  const source = binding.source()!;
  const agent = await binding.open(source.sourceGeneration, source.authorityEpoch, async () => true, () => {});
  await expect(agent.read()).resolves.toMatchObject({ sourceGeneration: "remote", input: { rgb: new Uint8Array([3, 2, 1]) } });
  await expect(agent.dispatch({ type: "text", text: "repair" } as BrowserInput, () => {})).resolves.toBe(true);
  expect(dispatched).toBe(1);
  await agent.close();
  await expect(binding.open("stale", source.authorityEpoch, async () => true, () => {})).rejects.toThrow();
});

test("cluster application repair returns the new LocalDesktop authority epoch", async () => {
  let epoch = 1, frame = 0, inputs = 0;
  const target = new LocalDesktop({ enable: async () => "crossdesk", disable() {} }, () => ({
    send: async (op: string) => {
      if (op === "grant" || op === "pause") epoch++;
      if (op === "input") inputs++;
      if (op === "capture") return { ok: true, epoch, width: 1, height: 1, frame: ++frame, format: "bgrx32", pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
      return { ok: true, epoch };
    }, exited: new Promise(() => {}), close: async () => {},
  }), new FakeClock());
  target.setRuntimeLifecycleHook(async () => {});
  const targetHub = new DesktopSharingHub();
  targetHub.add({ id: "remote", machineId: "machine.remote", surfaceId: "desktop.remote", desktop: target });
  try {
    await target.enable();
    const remote = new RemoteDesktop(request => targetHub.relay(request), {
      accountId: "::mao-desktop", surfaceId: "desktop.remote", title: "Linux", platform: "linux", desktopId: "remote",
    });
    await remote.enable();
    const binding = remote.applicationBinding();
    const before = binding.source()!;
    const agent = await binding.open(before.sourceGeneration, before.authorityEpoch, async () => true, () => {});
    await agent.read();
    await agent.dispatch({ type: "text", text: "repair" } as BrowserInput, () => {});
    expect(inputs).toBe(1);
    expect(binding.source()!.authorityEpoch).toBe(before.authorityEpoch + 1);
    await agent.close();
    await remote.disable();
  } finally { await target.disable(); }
});

test("desktop relay rejects an old clustered connection epoch after gateway replacement", async()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"node-a",nodeId:"A",machineId:"machine.win",surfaceId:"desktop.win",connectionEpoch:2,desktop:fake("win")});
  const bound=await hub.relay({desktopId:"node-a",op:"bind"});
  expect(bound).toMatchObject({connectionEpoch:2});
  await expect(hub.relay({desktopId:"node-a",op:"capture",generation:"win",connectionEpoch:1})).rejects.toThrow("连接代次");
  await expect(hub.relay({desktopId:"node-a",op:"capture",generation:"win",connectionEpoch:2})).resolves.toMatchObject({generation:"win"});
});

test("relay credential rotation retires clustered write leases and advances the connection epoch", async()=>{
  const clock = new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry = new CrossDeskDeviceRegistry(":memory:", clock);
  try {
    const registration = registry.register(
      registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,
      {platform:"linux",arch:"x64"},
    );
    const device = registration.device;
    const first = registry.upsertDesktopProjection(device.deviceId, {
      nodeId:"node-a", machineId:"machine-a", surfaceId:"desktop-a", title:"Linux",
      platform:"linux", endpoint:"https://node.example.invalid/relay", token:"relay-one",
    });
    const lease = registry.acquireDesktopLease(device.deviceId, {
      machineId:"machine-a", surfaceId:"desktop-a", holderId:"human-a", kind:"human",
    });
    const second = registry.upsertDesktopProjection(device.deviceId, {
      nodeId:"node-a", machineId:"machine-a", surfaceId:"desktop-a", title:"Linux",
      platform:"linux", endpoint:"https://node.example.invalid/relay", token:"relay-two",
    });
    expect(first.connectionEpoch).toBe(1);
    expect(second.connectionEpoch).toBe(2);
    expect(() => registry.renewDesktopLease(device.deviceId, {
      machineId:"machine-a", surfaceId:"desktop-a", holderId:"human-a", epoch:lease.lease.epoch,
      token:lease.token,
    })).toThrow("失效");
  } finally {
    registry.close();
  }
});

test("clustered desktop relay acquires and releases the durable human lease", async()=>{
  const clock = new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry = new CrossDeskDeviceRegistry(":memory:", clock);
  try {
    const deviceRegistration = registry.register(
      registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,
      {platform:"win32",arch:"x64"},
    );
    const device = deviceRegistration.device;
    registry.upsertDesktopProjection(device.deviceId, {
      nodeId:"node-a", machineId:"machine-a", surfaceId:"desktop-a", title:"Windows",
      platform:"win32", endpoint:"https://node.example.invalid/relay", token:"relay-secret",
    });
    const hub = new DesktopSharingHub({registry});
    hub.add({id:"remote",deviceId:device.deviceId,machineId:"machine-a",surfaceId:"desktop-a",desktop:fake("win")});

    const first = await hub.relay({desktopId:"remote",op:"takeover",generation:"win",holderId:"human-a"}) as {token:string};
    expect(first.token).toBe("token-win");
    clock.advance(20);
    await hub.relay({desktopId:"remote",op:"heartbeat",generation:"win",token:first.token,holderId:"human-a"});
    clock.advance(2);
    expect(() => registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"human-b",kind:"human"})).toThrow("占用");
    await expect(hub.relay({desktopId:"remote",op:"takeover",generation:"win",holderId:"human-b"})).rejects.toThrow("占用");

    await hub.relay({desktopId:"remote",op:"handback",generation:"win",token:first.token,holderId:"human-a"});
    const second = await hub.relay({desktopId:"remote",op:"takeover",generation:"win",holderId:"human-b"}) as {token:string};
    expect(second.token).toBe("token-win");
    await hub.relay({desktopId:"remote",op:"close",generation:"win"});
    const third = await hub.relay({desktopId:"remote",op:"takeover",generation:"win",holderId:"human-a"}) as {token:string};
    expect(third.token).toBe("token-win");
    await hub.disable();
    expect(registry.acquireDesktopLease(device.deviceId,{machineId:"machine-a",surfaceId:"desktop-a",holderId:"human-c",kind:"human"}).lease.holderId).toBe("human-c");
  } finally {
    registry.close();
  }
});

test("clustered desktop relay fences input after durable projection revocation", async()=>{
  const clock = new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const registry = new CrossDeskDeviceRegistry(":memory:", clock);
  try {
    const deviceRegistration = registry.register(
      registry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,
      {platform:"linux",arch:"x64"},
    );
    const device = deviceRegistration.device;
    registry.upsertDesktopProjection(device.deviceId, {
      nodeId:"node-a", machineId:"machine-a", surfaceId:"desktop-a", title:"Linux",
      platform:"linux", endpoint:"https://node.example.invalid/relay", token:"relay-secret",
    });
    const hub = new DesktopSharingHub({registry});
    hub.add({id:"remote",deviceId:device.deviceId,machineId:"machine-a",surfaceId:"desktop-a",desktop:fake("linux")});
    const lease = await hub.relay({desktopId:"remote",op:"takeover",generation:"linux",holderId:"human-a"}) as {token:string};

    registry.revoke(device.deviceId);
    await expect(hub.relay({desktopId:"remote",op:"input",generation:"linux",token:lease.token,
      value:{type:"text",text:"must-fail"}})).rejects.toThrow("不存在");
  } finally {
    registry.close();
  }
});

test("projected desktop leases are acquired by the target MAO relay", async () => {
  const clock = new FakeClock(new Date("2026-12-26T00:00:00Z"));
  const targetRegistry = new CrossDeskDeviceRegistry(":memory:", clock);
  const sourceRegistry = new CrossDeskDeviceRegistry(":memory:", clock);
  try {
    const registration = targetRegistry.register(
      targetRegistry.issue({clusterId:"cluster-a",expiresAt:"2026-12-27T00:00:00Z"}).token,
      {platform:"win32",arch:"x64"},
    );
    targetRegistry.upsertDesktopProjection(registration.device.deviceId, {
      nodeId:"target-node", machineId:"machine-a", surfaceId:"desktop-a", title:"Windows",
      platform:"win32", endpoint:"https://target.example.invalid/api/v1/browser/desktop/relay", token:"target-relay",
    });
    const targetHub = new DesktopSharingHub({registry:targetRegistry});
    targetHub.add({id:"target", deviceId:registration.device.deviceId, machineId:"machine-a", surfaceId:"desktop-a", desktop:fake("win")});
    const remote = new RemoteDesktop(request => targetHub.relay(request), {
      accountId:"::mao-desktop", surfaceId:"desktop-a", title:"Windows", platform:"win32",
      desktopId:"target", holderId:"relay:source-node",
    });
    const sourceHub = new DesktopSharingHub({registry:sourceRegistry});
    sourceHub.add({id:"target", endpoint:"https://target.example.invalid/api/v1/browser/desktop/relay",
      deviceId:registration.device.deviceId, machineId:"machine-a", surfaceId:"desktop-a", desktop:remote});
    await remote.enable();
    const lease = await sourceHub.relay({desktopId:"target",op:"takeover",generation:"win"}) as {token:string};
    expect(lease.token).toBe("token-win");
    await expect(targetHub.relay({desktopId:"target",op:"takeover",generation:"win",holderId:"relay:other"})).rejects.toThrow("占用");
    await sourceHub.relay({desktopId:"target",op:"handback",generation:"win",token:lease.token});
    await expect(targetHub.relay({desktopId:"target",op:"takeover",generation:"win",holderId:"relay:other"})).resolves.toMatchObject({token:"token-win"});
  } finally {
    sourceRegistry.close();
    targetRegistry.close();
  }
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

test("hub rejects duplicate projection ids and conflicting Machine surfaces instead of last-write-wins",()=>{
  const hub=new DesktopSharingHub();
  hub.add({id:"local",desktop:fake("local")});
  const endpoint="https://node.example.invalid/relay";
  const duplicate=hub.syncRemotes([
    {id:"remote",nodeId:"A",machineId:"machine.a",surfaceId:"desktop.a",endpoint,token:"secret-a",platform:"linux"},
    {id:"remote",nodeId:"B",machineId:"machine.b",surfaceId:"desktop.b",endpoint,token:"secret-b",platform:"linux"},
  ]);
  expect(duplicate.added).toEqual([]);
  expect(duplicate.failed).toEqual([{id:"remote",message:"重复的桌面投影登记"}]);
  expect(hub.list().map(item=>item.id)).toEqual(["local"]);

  const surface=hub.syncRemotes([
    {id:"remote-a",nodeId:"A",machineId:"machine.a",surfaceId:"desktop.a",endpoint,token:"secret-a",platform:"linux"},
    {id:"remote-b",nodeId:"B",machineId:"machine.a",surfaceId:"desktop.a",endpoint,token:"secret-b",platform:"linux"},
  ]);
  expect(surface.added).toEqual([]);
  expect(surface.failed).toEqual([
    {id:"remote-a",message:"同一 Machine 桌面表面存在冲突投影"},
    {id:"remote-b",message:"同一 Machine 桌面表面存在冲突投影"},
  ]);
  expect(hub.list().map(item=>item.id)).toEqual(["local"]);
});

test("hub rejects a projected surface that collides with a local or static desktop", () => {
  const hub = new DesktopSharingHub();
  hub.add({ id: "local", machineId: "machine.a", surfaceId: "desktop.a", desktop: fake("local") });
  const result = hub.syncRemotes([{
    id: "remote", nodeId: "N", machineId: "machine.a", surfaceId: "desktop.a",
    endpoint: "https://node.example.invalid/relay", token: "secret", platform: "linux",
  }]);
  expect(result.added).toEqual([]);
  expect(result.failed).toEqual([{ id: "remote", message: "同一 Machine 桌面表面已被本机或静态桌面登记" }]);
  expect(hub.list().map(item => item.id)).toEqual(["local"]);
});

test("Machine-scoped application routes reject ambiguous multi-surface registrations", () => {
  const hub = new DesktopSharingHub();
  hub.add({ id: "desktop-a", machineId: "machine.a", surfaceId: "surface.a", desktop: fake("a") });
  hub.add({ id: "desktop-b", machineId: "machine.a", surfaceId: "surface.b", desktop: fake("b") });
  expect(() => hub.applicationCatalogForMachine("machine.a")).toThrow("不唯一");
  expect(() => hub.applicationBindingForMachine("machine.a")).toThrow("不唯一");
});

test("remote application writes derive a distinct durable holder from requestId", async () => {
  const calls: Record<string, unknown>[] = [];
  const remote = new RemoteDesktop(async request => {
    calls.push(request);
    if (request.op === "bind") return { generation: "g" };
    if (request.op === "capture") return { generation: "g", width: 1, height: 1, frame: 1, pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
    if (request.op === "application.catalog") return { applicationId: "editor", generation: "app-g", revision: "r1", tools: [{ name: "write", inputSchema: {}, effect: "write" }] };
    if (request.op === "application.call") return { result: { ok: true } };
    return {};
  }, { accountId: "::mao-desktop", surfaceId: "desktop.a", title: "Linux", platform: "linux", desktopId: "remote", holderId: "relay:node-a" });
  await remote.enable();
  const provider = await remote.applicationCatalog.provider("editor");
  await provider.actions[0]!.invoke({}, "request-42");
  const call = calls.find(item => item.op === "application.call");
  expect(call).toMatchObject({ holderId: "relay:node-a:request-42" });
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

test("remote desktop retires a watched tab when a relay replays an older frame", async () => {
  let frame = 1;
  const remote = new RemoteDesktop(async request => {
    if (request.op === "bind") return { generation: "g", connectionEpoch: 4 };
    return { generation: "g", connectionEpoch: 4, width: 1, height: 1, frame,
      pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
  }, { accountId: "::mao-desktop", surfaceId: "desktop.win", title: "Windows", platform: "win32" });
  await remote.enable();
  frame = 2;
  await expect(remote.frame()).resolves.toMatchObject({ frame: 2 });
  frame = 1;
  await expect(remote.frame()).rejects.toThrow("代次或尺寸");
  expect(remote.status()).toBe("failed");
  expect(remote.tab()).toBeUndefined();
});

test("remote desktop retires a watched tab when a later frame is stale or oversized", async () => {
  let stale = false;
  const remote = new RemoteDesktop(async request => {
    if (request.op === "bind") return { generation: "g" };
    if (stale) return { generation: "replaced", width: 1, height: 1, frame: 2, pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
    return { generation: "g", width: 1, height: 1, frame: 1, pixels: Buffer.from([1, 2, 3, 0]).toString("base64") };
  }, { accountId: "::mao-desktop", surfaceId: "desktop.win", title: "Windows", platform: "win32" });
  await remote.enable();
  expect(remote.status()).toBe("watch");
  stale = true;
  await expect(remote.frame()).rejects.toThrow("代次或尺寸");
  expect(remote.status()).toBe("failed");
  expect(remote.tab()).toBeUndefined();

  const oversized = new RemoteDesktop(async request => {
    if (request.op === "bind") return { generation: "g" };
    return { generation: "g", width: 16_385, height: 1, frame: 1, pixels: "" };
  }, { accountId: "::mao-desktop", surfaceId: "desktop.win", title: "Windows", platform: "win32" });
  await expect(oversized.enable()).rejects.toThrow("代次或尺寸");
  expect(oversized.status()).toBe("failed");
  expect(oversized.tab()).toBeUndefined();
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
