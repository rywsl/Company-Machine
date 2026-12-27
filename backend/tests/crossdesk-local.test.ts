// @external-acceptance-file
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canonicalBytes, digestBytes, FakeClock } from "../src/legacy/foundation";
import { CrossDeskRelease, crossDeskProtocol, type HostRelease } from "../src/crossdesk-release";
import { LocalDesktop, desktopPlatformTitle, type DesktopCommand } from "../src/crossdesk-local";
import { WorkbenchViewer } from "../src/browser-socket";
import type { ManagedBrowser } from "../src/managed-browser";
import type { BrowserAuthorizations } from "../src/browser-authorization";
import type { Provider } from "../src/capabilities/common";

const wait = (ms:number) => new Promise(resolve => setTimeout(resolve,ms));

test("desktop platform labels match the native CrossDesk target",()=>{
  expect(desktopPlatformTitle("win32")).toBe("Windows");
  expect(desktopPlatformTitle("darwin")).toBe("macOS");
  expect(desktopPlatformTitle("linux")).toBe("Linux");
});

test("desktop cannot enable without a Machine lifecycle supervisor", async () => {
  let enabled = false;
  const desktop = new LocalDesktop({ enable: async () => { enabled = true; return "signed"; }, disable() {} }, () => ({
    send: async () => ({ ok: true, epoch: 1 }),
    exited: new Promise(() => {}),
    close: async () => {},
  }));
  await expect(desktop.enable()).rejects.toMatchObject({ code: "CROSSDESK_UNAVAILABLE" });
  expect(enabled).toBe(false);
  expect(desktop.status()).toBe("failed");
  await desktop.disable();
});

test("desktop installation is opt-in, coalesced, pinned to the platform and cancelled by revocation", async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-host-release-"));
  const cache = join(root,"cache");
  const keys = generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  let bytes = new TextEncoder().encode("component");
  const manifest:HostRelease = {component:"host",platform:process.platform,arch:process.arch,version:"1.0",source:"d".repeat(40),
    protocol:crossDeskProtocol,digest:digestBytes(bytes),size:bytes.length};
  let invalid = false, reads = 0, downloads = 0, slow = false;
  const service = Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/manifest") {
      reads++;
      const signature = sign(null,canonicalBytes(manifest),createPrivateKey(keys.privateKey)).toString("base64");
      return Response.json({manifest,signature:invalid ? "invalid":signature,url:url.origin+"/host?temporary=only"});
    }
    downloads++;
    if (slow) await wait(150);
    return new Response(bytes);
  }});
  const release = new CrossDeskRelease(()=>({cache,key:keys.publicKey,manifest:service.url.origin+"/manifest"}));
  try {
    expect(reads).toBe(0);
    expect(existsSync(cache)).toBe(false);
    const [a,b] = await Promise.all([release.enable(),release.enable()]);
    expect(a).toBe(b);
    expect([reads,downloads]).toEqual([1,1]);
    expect(await release.enable()).toBe(a);
    expect(downloads).toBe(1);
    invalid=true;
    await expect(release.enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    invalid=false;
    manifest.arch="wrong";
    await expect(release.enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    manifest.arch=process.arch;
    writeFileSync(a, "wrong", "utf8");
    expect(await release.enable()).toBe(a);
    expect(await Bun.file(a).text()).toBe("component");
    bytes = new TextEncoder().encode("bad bytes");
    manifest.digest = digestBytes(new TextEncoder().encode("new bytes"));
    await expect(release.enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    bytes = new TextEncoder().encode("new bytes");
    slow=true;
    const pending = release.enable();
    await wait(20);
    release.disable();
    await expect(pending).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    expect(existsSync(join(cache,manifest.digest.slice(7)))).toBe(false);
    expect(await Bun.file(a).text()).toBe("component");
  } finally { release.disable(); await service.stop(true); rmSync(root,{force:true,recursive:true}); }
});

test("desktop lifecycle hook follows CrossDesk enable and disable", async () => {
  const events: string[] = [];
  let closed = 0;
  const desktop = new LocalDesktop({enable: async () => "signed", disable() {}}, () => ({
    send: async (op, args) => {
      if (op === "bind") return {ok:true, epoch:1};
      if (op === "capture") return {ok:true, epoch:1, width:1, height:1, pixels:"AQIDBA==", frame:1, format:"bgrx32"};
      throw new Error(`unexpected ${op} ${JSON.stringify(args)}`);
    },
    exited: new Promise(() => {}),
    close: async () => { closed++; },
  }));
  desktop.setRuntimeLifecycleHook(async (type) => { events.push(type); });
  try {
    await desktop.enable();
    expect(desktop.status()).toBe("watch");
    await desktop.disable();
    expect(events).toEqual(["start", "ready", "stop", "stopped"]);
    expect(closed).toBe(1);
  } finally { await desktop.disable(); }
});

test("desktop lifecycle hook degrades when CrossDesk startup fails", async () => {
  const events: string[] = [];
  const desktop = new LocalDesktop({enable: async () => "signed", disable() {}}, () => ({
    send: async (op) => {
      if (op === "bind") return {ok:false, epoch:0};
      throw new Error(`unexpected ${op}`);
    },
    exited: new Promise(() => {}),
    close: async () => {},
  }));
  desktop.setRuntimeLifecycleHook(async (type) => { events.push(type); });
  await expect(desktop.enable()).rejects.toHaveProperty("code", "CROSSDESK_UNAVAILABLE");
  expect(events).toEqual(["start", "degrade"]);
  expect(desktop.status()).toBe("failed");
  await desktop.disable();
});

test("CrossDesk host parent provider callback keeps catalog and call fenced by revision and generation", async () => {
  let parentProvider: ((request:Record<string,unknown>) => Promise<Record<string,unknown>>) | undefined;
  let epoch = 1;
  const desktop = new LocalDesktop({enable:async()=>"signed",disable(){}}, () => ({
    send: async (op) => {
      if (op === "bind") return {ok:true,epoch:1};
      if (op === "capture") return {ok:true,epoch,width:1,height:1,pixels:"AQIDBA==",frame:1,format:"bgrx32"};
      return {ok:true,epoch};
    },
    setApplicationProvider(handler) { parentProvider = handler; },
    exited: new Promise(() => {}),
    close: async () => {},
  }));
  desktop.setRuntimeLifecycleHook(async () => {});
  const provider:Provider = {actions:[{
    name:"probe", description:"probe", input:{type:"object",properties:{}},
    binding:{readOnly:true}, invoke:async () => ({structuredContent:{ok:true}}),
  }, {
    name:"write", description:"write", input:{type:"object",properties:{value:{type:"string"}}},
    binding:{readOnly:false}, invoke:async input => ({structuredContent:{value:input.value}}),
  }], resources:[{uri:"memo://demo",name:"Demo state"}], prompts:[{name:"summarize",description:"Summarize"}],
    readResource:async(uri)=>({contents:[{uri,text:"local"}]}),
    getPrompt:async(name)=>({messages:[{role:"user",content:{type:"text",text:name}}]}),
  };
  try {
    await desktop.enable();
    expect(parentProvider).toBeDefined();
    const binding = desktop.applicationBinding();
    const target = binding.source()!;
    binding.registerApplicationProvider!("demo.app", provider, "r1", target.sourceGeneration);
    await expect(parentProvider!({type:"application_provider.request",requestId:"catalog-1",op:"application.catalog",applicationId:"demo.app"}))
      .resolves.toMatchObject({applicationId:"demo.app",revision:"r1",generation:target.sourceGeneration});
    await expect(parentProvider!({type:"application_provider.request",requestId:"call-1",op:"application.call",applicationId:"demo.app",tool:"write",input:{value:"ok"},applicationRevision:"r1",applicationGeneration:target.sourceGeneration}))
      .resolves.toMatchObject({result:{structuredContent:{value:"ok"}}});
    await expect(parentProvider!({type:"application_provider.request",requestId:"resource-1",op:"application.resource.read",applicationId:"demo.app",uri:"memo://demo",applicationRevision:"r1",applicationGeneration:target.sourceGeneration}))
      .resolves.toMatchObject({result:{contents:[{text:"local"}]}});
    await expect(parentProvider!({type:"application_provider.request",requestId:"prompt-1",op:"application.prompt.get",applicationId:"demo.app",name:"summarize",arguments:{},applicationRevision:"r1",applicationGeneration:target.sourceGeneration}))
      .resolves.toMatchObject({result:{messages:[{role:"user"}]}});
    await expect(parentProvider!({type:"application_provider.request",requestId:"stale",op:"application.call",applicationId:"demo.app",tool:"write",input:{value:"x"},applicationRevision:"old",applicationGeneration:target.sourceGeneration}))
      .rejects.toMatchObject({code:"CROSSDESK_APPLICATION_CALL_FAILED"});
    await expect(parentProvider!({type:"application_provider.request",requestId:"unknown",op:"application.call",applicationId:"demo.app",tool:"missing",input:{},applicationRevision:"r1",applicationGeneration:target.sourceGeneration}))
      .rejects.toMatchObject({code:"CROSSDESK_APPLICATION_CALL_FAILED"});
    binding.clearApplicationProvider!("demo.app");
    await expect(parentProvider!({type:"application_provider.request",requestId:"cleared",op:"application.catalog",applicationId:"demo.app"}))
      .rejects.toMatchObject({code:"CROSSDESK_APPLICATION_PROVIDER_UNAVAILABLE"});
    await desktop.disable();
    await expect(parentProvider!({type:"application_provider.request",requestId:"closed",op:"application.catalog",applicationId:"demo.app"}))
      .rejects.toMatchObject({code:"CROSSDESK_APPLICATION_PROVIDER_UNAVAILABLE"});
  } finally { await desktop.disable(); }
});

test("CrossDesk runtime bridge retires the capability registry across desktop generations", async () => {
  let parentProvider: ((request:Record<string,unknown>) => Promise<Record<string,unknown>>) | undefined;
  let launches = 0;
  const desktop = new LocalDesktop({enable:async()=>"signed",disable(){}}, () => {
    launches++;
    return {
      send: async (op) => {
        if (op === "bind") return {ok:true,epoch:1};
        if (op === "capture") return {ok:true,epoch:1,width:1,height:1,pixels:"AQIDBA==",frame:1,format:"bgrx32"};
        return {ok:true,epoch:1};
      },
      setApplicationProvider(handler) { parentProvider = handler; },
      exited: new Promise(() => {}),
      close: async () => {},
    };
  });
  desktop.setRuntimeLifecycleHook(async () => {});
  const provider:Provider = {actions:[{
    name:"inspect", description:"inspect", input:{type:"object",properties:{},additionalProperties:false},
    binding:{readOnly:true}, invoke:async()=>({structuredContent:{ok:true}}),
  }]};
  try {
    await desktop.enable();
    const first = desktop.applicationBinding().source()!;
    desktop.applicationBinding().registerApplicationProvider!("fixture.app", provider, "r1", first.sourceGeneration);
    await expect(parentProvider!({type:"application_provider.request",requestId:"first",op:"application.catalog",applicationId:"fixture.app"}))
      .resolves.toMatchObject({revision:"r1",generation:first.sourceGeneration});
    await desktop.disable();
    await desktop.enable();
    const second = desktop.applicationBinding().source()!;
    expect(launches).toBe(2);
    expect(second.sourceGeneration).not.toBe(first.sourceGeneration);
    desktop.applicationBinding().registerApplicationProvider!("fixture.app", provider, "stale", first.sourceGeneration);
    await expect(parentProvider!({type:"application_provider.request",requestId:"stale",op:"application.catalog",applicationId:"fixture.app"}))
      .rejects.toMatchObject({code:"CROSSDESK_APPLICATION_PROVIDER_UNAVAILABLE"});
    desktop.applicationBinding().registerApplicationProvider!("fixture.app", provider, "r2", second.sourceGeneration);
    await expect(parentProvider!({type:"application_provider.request",requestId:"second",op:"application.catalog",applicationId:"fixture.app"}))
      .resolves.toMatchObject({revision:"r2",generation:second.sourceGeneration});
  } finally { await desktop.disable(); }
});

test("a desktop-only workbench streams a real frame format, gates input on source confirmation and pauses on viewer loss", async () => {
  const clock = new FakeClock();
  let epoch=1,frame=0,launches=0,closed=0;
  const wire:Record<string,unknown>[]=[];
  const send:DesktopCommand=async (op,args)=>{
    wire.push({op,...args});
    if(op==="bind")return {ok:true,epoch:1};
    expect(args.epoch).toBe(epoch);
    if(op==="grant"||op==="pause"){epoch++;frame=0;}
    if(op==="capture")return {ok:true,epoch,width:2,height:1,pixels:"AAAAAP///wA=",frame:++frame,format:"bgrx32"};
    return {ok:true,epoch};
  };
  const desktop = new LocalDesktop({enable:async()=>"signed",disable(){}},()=>{
    launches++;
    return {send,exited:new Promise(()=>{}),close:async()=>{closed++;}};
  },clock);
  desktop.setRuntimeLifecycleHook(async () => {});
  const chrome = { status:()=>({enabled:false,state:"disabled"}) } as ManagedBrowser;
  const viewer = new WorkbenchViewer(chrome,{} as BrowserAuthorizations,async()=>{throw Error("Chrome must stay disabled");},
    ()=>{},clock,()=>false,undefined,desktop);
  const states:any[] = [], frames:Uint8Array[]=[];
  viewer.open({data:{viewer},send(data){ if(typeof data==="string")states.push(JSON.parse(data));else frames.push(data);return 1;},
    close(){},getBufferedAmount:()=>0});
  const message=(data:unknown)=>viewer.receive(JSON.stringify(data));
  try{
    desktop.onChange(()=>viewer.refresh());
    message({type:"watch",workspace:true});
    await wait(5);
    expect(launches).toBe(0);
    await Promise.all([desktop.enable(),desktop.enable()]);
    await wait(5);
    expect(launches).toBe(1);
    const [tab] = states.at(-1).workspace.tabs;
    expect(tab).toMatchObject({desktop:true,title:desktopPlatformTitle()});
    message({type:"view",account:tab.accountId,tab:tab.id,width:640,height:480,scale:1,generation:1});
    await wait(10);
    expect([...frames[0].slice(4,6)]).toEqual([66,77]);
    message({type:"ack",generation:1});
    const offer=states.at(-1);
    const command=(id:number,name:string,body:object)=>message({type:"command",id,path:offer.path+"/"+name,generation:1,body});
    command(1,"input",{input:{type:"text",text:"before"}});
    await wait(5);
    expect(wire.some(item=>item.op==="input"||item.op==="grant")).toBe(false);
    command(2,"takeover",{challenge:offer.challenge});
    await wait(10);
    const {token}=states.find(row=>row.type==="result"&&row.id===2).result;
    command(3,"input",{token,input:{type:"text",text:"中文"}});
    await wait(10);
    expect(wire.filter(item=>item.op==="input")).toEqual([{op:"input",epoch:2,actor:"human",seq:1,frame:1,packet:{type:13,text:"中文"}}]);
    viewer.close();
    await wait(10);
    expect(desktop.controlStatus()).toBe("paused");
    expect(wire.at(-1)?.op).toBe("pause");
    await desktop.disable();
    expect(desktop.tab()).toBeUndefined();
    expect(closed).toBe(1);
  } finally {viewer.close();await desktop.disable();}
});

import {startCrossDesk} from "../src/crossdesk-local";

if (process.platform === "win32" && process.env.MAO_CROSSDESK_TEST_HOST && process.env.MAO_CROSSDESK_TEST_WINDOW) {
  // @optional-acceptance requires the real Windows CrossDesk fixture pair.
  test("the fork host captures and changes only the dedicated Windows test window over Bun IPC", {timeout:25_000}, async()=>{
    const fixture = Bun.spawn([process.env.MAO_CROSSDESK_TEST_WINDOW!],{stdin:"ignore",stdout:"pipe",stderr:"inherit",windowsHide:true});
    const reader = fixture.stdout.getReader();
    const [hwnd,pid,created] = new TextDecoder().decode((await reader.read()).value).trim().split(" ");
    const desktop = new LocalDesktop({enable:async()=>process.env.MAO_CROSSDESK_TEST_HOST!,disable(){}}, path=>{
      const pipe=startCrossDesk(path);
      return {...pipe,send:(op,args)=>pipe.send(op,op==="bind"?{...args,window:{hwnd:Number(hwnd),pid:Number(pid),created}}:args)};
    });
    desktop.setRuntimeLifecycleHook(async () => {});
    try {
      expect(Number(pid)).toBe(fixture.pid);
      await desktop.enable();
      const tab=desktop.tab()!;
      const first=await desktop.frame();
      expect([first.width,first.height]).toEqual([320,160]);
      expect([...first.pixels.slice(0,3)]).toEqual([201,99,18]);
      const binding=desktop.applicationBinding();
      const provider={actions:[{
        name:"fixture.inspect", description:"Inspect fixture", input:{type:"object",properties:{}},
        binding:{readOnly:true}, invoke:async()=>({structuredContent:{fixture:true}}),
      }]};
      binding.registerApplicationProvider!("fixture.app",provider as any,"r1",tab.id);
      const catalog=await desktop.applicationCatalog.discover("fixture.app");
      expect(catalog).toMatchObject({applicationId:"fixture.app",revision:"r1",generation:tab.id});
      const bridge=await desktop.applicationCatalog.provider("fixture.app");
      await expect(bridge.actions[0]!.invoke({})).resolves.toMatchObject({structuredContent:{fixture:true}});
      const current=async()=>true;
      const {token}=await desktop.claim(tab.accountId,tab.id,current);
      await desktop.input(tab.accountId,tab.id,token,{type:"text",text:"中文"},current);
      expect([...(await desktop.frame()).pixels.slice(0,3)]).toEqual([34,150,120]);
      await desktop.finishControl(tab.accountId,tab.id,token,"handback",current);
      await expect(desktop.input(tab.accountId,tab.id,token,{type:"text",text:"late"},current)).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
      expect(desktop.status()).toBe("watch");
    }finally{
      await desktop.disable();
      if(fixture.exitCode===null)fixture.kill();
      await fixture.exited;
    }
  });
}

import { PerceptionRuntime } from "../src/perception-runtime";
import type { DesktopBinding } from "../src/crossdesk-local";

test("configuration input needs a unique unchanged unchecked native control even when pixels are unchanged",async()=>{
  let epoch=1,frame=0,sends=0,pixel=1;
  const input={type:"enable_checkbox" as const,box:[0,0,1,1] as [number,number,number,number]};
  const off={role:"checkbox",box:input.box,enabled:true,checked:false};
  let elements=[off];
  const send:DesktopCommand=async(op,args)=>{
    if (op==="grant" || op==="pause") epoch++;
    if (op==="enable_checkbox") {
      sends++;
      expect(args).toMatchObject({actor:"agent",box:input.box,seq:1,frame});
      return {ok:true,epoch,status:"checked"};
    }
    if (op==="capture")return {ok:true,epoch,width:1,height:1,frame:++frame,format:"bgrx32",
      pixels:Buffer.from([pixel,0,0,0]).toString("base64"),...(args.checkboxes===true && {elements})};
    return {ok:true,epoch};
  };
  const desktop=new LocalDesktop({enable:async()=>"approved",disable(){}},()=>({
    send,close:async()=>{},exited:new Promise(()=>{}),
  }));
  desktop.setRuntimeLifecycleHook(async () => {});
  const binding=desktop.applicationBinding();
  try {
    await desktop.enable();
    const target=binding.source()!;
    const agent=await binding.open(target.sourceGeneration,target.authorityEpoch,async()=>true,()=>{});
    for (const controls of [[],[off,off],[{...off,checked:true}],[{...off,enabled:false}]]) {
      elements=controls;
      await agent.read();
      await expect(agent.dispatch(input,()=>{})).rejects.toHaveProperty("code","CROSSDESK_UNAVAILABLE");
    }
    elements=[off];
    await agent.read();
    elements=[{...off,checked:true}];
    await expect(agent.dispatch(input,()=>{})).rejects.toHaveProperty("code","CROSSDESK_UNAVAILABLE");
    expect(sends).toBe(0);
    elements=[off];
    await agent.read();
    pixel=2;
    expect(await agent.dispatch(input,()=>{})).toBe(true);
    await expect(agent.dispatch(input,()=>{})).rejects.toHaveProperty("code","CROSSDESK_UNAVAILABLE");
    expect(sends).toBe(1);
    await agent.close();
  }finally{await desktop.disable();}
});

test("desktop takeover invalidates the old MCU source and requires a new observation before agent input", async () => {
  const clock = new FakeClock();
  let epoch=1, frame=0, changed=false, revoked=0,controls=false;
  const ops:string[]=[];
  const send:DesktopCommand = async (op,args)=>{
    if(op==="bind")expect(args.agent).toBe(true);
    if(op==="grant"||op==="pause"){epoch++;frame=0;}
    ops.push(op + (args.actor ? "."+args.actor:""));
    if(op==="capture")return {ok:true,epoch,width:1,height:1,...(controls && {elements:[{role:"button",box:[0,0,1,1],enabled:true}]}),pixels:changed?"AAAAAA==":"AQIDAA==",frame:++frame,format:"bgrx32"};
    return {ok:true,epoch};
  };
  const desktop=new LocalDesktop({enable:async()=>"signed",disable(){}},()=>({
    send,exited:new Promise(()=>{}),close:async()=>{},
  }),clock);
  desktop.setRuntimeLifecycleHook(async () => {});
  let binding!: DesktopBinding;
  const runtime=desktop.bindRuntime(source=>{binding=source;return new PerceptionRuntime();});
  const active=async()=>true;
  const packet={type:"text" as const,text:"test"};
  try{
    expect(binding.source()).toBeUndefined();
    await desktop.enable();
    const target=binding.source()!;
    const open=()=>binding.open(target.sourceGeneration,target.authorityEpoch,active,()=>{revoked++;});
    const agent=await open();
    expect(desktop.controlStatus()).toBe("agent");
    await expect(agent.dispatch(packet,()=>{})).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    const input=(await agent.read()).input;
    expect([...input.rgb]).toEqual([3,2,1]);
    controls=true;
    await expect(agent.dispatch(packet,()=>{})).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    await agent.read();
    changed=true;
    await expect(agent.dispatch(packet,()=>{})).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    await agent.read();
    expect(await agent.dispatch(packet,()=>{})).toBe(true);
    const tab=desktop.tab()!;
    const {token}=await desktop.claim(tab.accountId,tab.id,active);
    expect(revoked).toBe(1);
    expect(ops.indexOf("pause")).toBeLessThan(ops.indexOf("grant.human"));
    expect(binding.source()).toBeUndefined();
    await expect(agent.read()).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    await expect(open()).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    await desktop.finishControl(tab.accountId,tab.id,token,"handback",active);
    await expect(open()).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    const next=binding.source()!;
    expect(next.authorityEpoch).toBeGreaterThan(target.authorityEpoch);
    const resumed=await binding.open(next.sourceGeneration,next.authorityEpoch,active,()=>{revoked++;});
    await expect(resumed.dispatch(packet,()=>{})).rejects.toMatchObject({code:"CROSSDESK_UNAVAILABLE"});
    await resumed.close();
    expect(ops.filter(op=>op==="input.agent")).toHaveLength(1);
  }finally{await desktop.disable();runtime.close();}
});

import { pathToFileURL } from "node:url";
import { ManagedDatabase } from "../src/sqlite";
import { PerceptionEventService,SyncPerceptionEventStore } from "../src/perception-events";
import { crossDeskMcu,mergeDesktopControls } from "../src/crossdesk-mcu";

test("window semantics preserve model indices and conflicts without granting input",()=>{
  const page={objects:[{box:[10,10,50,40],role:"unknown",ref:"r1"},{box:[60,20,80,40],role:"button"}]};
  const result=mergeDesktopControls(page,[{role:"button",box:[11,10,50,40],enabled:true},
    {role:"textbox",box:[60,20,80,40],enabled:true},{role:"listbox",box:[120,20,180,100],enabled:false}]);
  expect(result).toMatchObject({objects:[{ref:"r1",role:"button",can_act:false},{role:"button"},
    {source:"window",role:"textbox",can_act:false,conflict:true},{source:"window",role:"listbox",can_act:false,enabled:false}]});
  expect(page.objects[0].role).toBe("unknown");
  const compact=mergeDesktopControls({objects:[
    {role:"button",ref:"r2",source:"vision",inferred:false,interacted:false,group:0,sources:[],can_act:false},
    {role:"label",ref:"r3",source:"vision",inferred:true,interacted:false,group:1,sources:[2],can_act:false},
  ]},[{role:"list",box:[1,2,20,22],enabled:true}]) as {objects:object[]};
  expect(compact.objects[0]).toEqual({role:"button",ref:"r2",source:"vision",can_act:false});
  expect(compact.objects[1]).toMatchObject({ref:"r3",sources:[2],inferred:true,group:1});
});

if (process.platform==="win32" && process.env.MAO_CROSSDESK_TEST_HOST && process.env.MAO_CROSSDESK_TEST_WINDOW &&
    process.env.MAO_MCU_TEST_MODULE && process.env.MAO_MCU_TEST_LIBRARY && process.env.MAO_MCU_TEST_ORT) {
  // @optional-acceptance requires the native MCU and CrossDesk fixture environment.
  test("the native MCU model observes an authorized CrossDesk window and retains geometric controls",{timeout:50000},async()=>{
    const {createMaoV62Host}=await import(pathToFileURL(process.env.MAO_MCU_TEST_MODULE!).href);
    const child=Bun.spawn([process.env.MAO_CROSSDESK_TEST_WINDOW!],{stdin:"ignore",stdout:"pipe",stderr:"inherit",windowsHide:true});
    const [hwnd,pid,created]=new TextDecoder().decode((await child.stdout.getReader().read()).value).trim().split(" ");
    const operations:string[]=[];
    const desktop=new LocalDesktop({enable:async()=>process.env.MAO_CROSSDESK_TEST_HOST!,disable(){}},path=>{
      const pipe=startCrossDesk(path);
      return {...pipe,send:(op,args)=>{
        operations.push(op);
        return pipe.send(op,op==="bind"?{...args,window:{hwnd:Number(hwnd),pid:Number(pid),created}}:args);
      }};
    });
    desktop.setRuntimeLifecycleHook(async () => {});
    const db=new ManagedDatabase(":memory:");
    const journal=mkdtempSync(join(tmpdir(),"mao-crossdesk-native-"));
    let approved=false;
    const runtime=desktop.bindRuntime(crossDeskMcu({
      approval:{approve:async()=>approved},
      events:new PerceptionEventService(new SyncPerceptionEventStore(db)),
      createHost:connect=>createMaoV62Host({library:process.env.MAO_MCU_TEST_LIBRARY,runtime:process.env.MAO_MCU_TEST_ORT,
        threads:2,v6:{authorized:(_ticket:unknown,mode:string)=>mode==="read"}},connect),
      authorize:async scope=>["reader","writer"].includes(scope.unitId)?{
        ...(scope.unitId==="writer" && {text:{
          journalPath:join(journal,"segment.sqlite"),existing:false,
          approve:step=>step.target==="fixture" && step.text==="中文",
          current:()=>child.exitCode===null && Number(pid)===child.pid && approved,
          inspect:async frame=>{
            const pixel=[...frame.input.rgb.slice(0,3)].join(",");
            const same=Number(pid)===child.pid && child.exitCode===null && frame.input.width===320 &&
              frame.input.height===160 && ["18,99,201","120,150,34"].includes(pixel);
            return {id:"fixture",revision:1,visible:same,enabled:same,unique:same,unoccluded:same,
              focused:same && desktop.controlStatus()==="agent",state:pixel,effectObserved:pixel==="120,150,34"};
          },
        }}),
        taskRevision:1,isolationDomain:"test",budget:{maxLeaseDurationMs:30000,maxNewTokensPerDecision:16000,
          maxVisualTokensPerMinute:0,maxImagesPerDecision:0,maxImagesPerMinute:0,maxCaptureRate:20,maxInferenceRate:20,
          maxGpuMemoryBytes:0,maxRetainedEvidenceBytes:2048,maxTaskCost:20},
      }:undefined,
    }));
    try{
      await desktop.enable();
      const caller={businessSystemId:"app",projectId:"test",unitRunId:"test",runId:"test",unitId:"reader",attempt:1};
      const request={op:"observe",surfaceId:"desktop.local",consistency:"fresh",includePage:true,timeoutMs:8000,
        perception:{mode:"on_demand",purpose:"test"}};
      await expect(runtime.invoke({...caller,unitId:"unrelated"},request,()=>true)).rejects.toThrow();
      const response=await runtime.invoke(caller,request,()=>true);
      expect(response.status).toBe("ok");
      expect(response.sourceSequence).toBeGreaterThan(0);
      expect(response.page).toMatchObject({width:320,height:160});
      const objects=(response.page as {objects:Array<Record<string,unknown>>}).objects;
      expect(objects.some(o=>o.role==="button" && o.can_act===false)).toBe(true);
      expect(JSON.stringify(response)).not.toContain("private label");
      expect(operations.filter(op=>op==="input"||op==="grant")).toEqual([]);
      await runtime.invoke(caller,{op:"stop",surfaceId:"desktop.local",leaseId:response.leaseId},()=>true);
      const writer={...caller,unitId:"writer",unitRunId:"authorized"};
      const observed=await runtime.invoke(writer,{...request,includePage:false},()=>true);
      const execute=(view:Record<string,unknown>)=>runtime.invoke(writer,{op:"execute",surfaceId:"desktop.local",leaseId:view.leaseId,
        plan:{scope:view.scope,basis:view.decision,planId:"type_test",maxSteps:1,deadlineMs:8000,onUnexpected:"pause",
          preconditions:[],invalidationConditions:[],deferredPolicy:{maxDeferredSteps:0,maxDeferredDurationMs:0,maxVerificationDistance:0},
          steps:[{actionId:"type_text",kind:"type",target:"fixture",text:"中文",risk:"low",
            verify:{mode:"effect",conditions:[{kind:"state_equals",target:"fixture",value:"120,150,34"}]}}]}},()=>true);
      await expect(execute(observed)).rejects.toMatchObject({code:"EXECUTION_AUTHORITY_DENIED"});
      expect(operations.filter(op=>op==="input" || op==="grant")).toEqual([]);
      approved=true;
      const live=await runtime.invoke(writer,{op:"observe",surfaceId:"desktop.local",leaseId:observed.leaseId,
        consistency:"fresh",includePage:false,timeoutMs:8000},()=>true);
      const executed=await execute(live);
      expect({executed,operations}).toMatchObject({executed:{status:"completed"}});
      expect(operations.filter(op=>op==="input")).toHaveLength(1);
      expect([...(await desktop.frame()).pixels.slice(0,3)]).toEqual([34,150,120]);
      const tab=desktop.tab()!;
      const current=async()=>true;
      const {token}=await desktop.claim(tab.accountId,tab.id,current);
      await expect(runtime.invoke(writer,{op:"observe",surfaceId:"desktop.local",leaseId:live.leaseId},current)).rejects.toThrow();
      await desktop.finishControl(tab.accountId,tab.id,token,"handback",current);
    } finally {
      await runtime.close();
      await desktop.disable();
      db.close();
      rmSync(journal,{recursive:true,force:true,maxRetries:5});
      if(child.exitCode===null)child.kill();
      await child.exited;
    }
  });
}

test("signed host upgrades preflight before activation and only fall back to a freshly authorized digest",{timeout:30000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-channel-check-"));
  const keys=generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
  const good=new TextEncoder().encode("working");
  const broken=new TextEncoder().encode("failing");
  const release=(sequence:number,bytes:Uint8Array,fallbackDigest?:string):HostRelease=>({
    component:"host",platform:process.platform,arch:process.arch,version:String(sequence),source:"a".repeat(40),
    protocol:crossDeskProtocol,digest:digestBytes(bytes),size:bytes.length,channel:{sequence,expiresAt:new Date(Date.now()+60000).toISOString(),
      ...(fallbackDigest && {fallbackDigest})},
  });
  const first=release(1,good);
  let manifest=first,bytes=good,invalid=false,checks=0;
  const service=Bun.serve({hostname:"127.0.0.1",port:0,fetch(req){
    const url=new URL(req.url);
    if(url.pathname==="/manifest"){
      const signature=sign(null,canonicalBytes(manifest),createPrivateKey(keys.privateKey)).toString("base64");
      return Response.json({manifest,signature:invalid?"invalid":signature,url:url.origin+"/host?ephemeral=1"});
    }
    return new Response(bytes);
  }});
  const settings=()=>({cache:root,key:keys.publicKey,manifest:service.url.origin+"/manifest",requireChannel:true});
  const channel=()=>new CrossDeskRelease(settings,async path=>{
    checks++;
    if(await Bun.file(path).text()!=="working")throw Error("failed health");
  });
  try{
    const active=await channel().enable();
    expect(checks).toBe(1);
    manifest=release(2,broken,first.digest);bytes=broken;
    expect(await channel().enable()).toBe(active);
    expect(checks).toBe(3);
    manifest=first;bytes=good;
    await expect(channel().enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    manifest=release(2,good);
    await expect(channel().enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    manifest=release(3,broken,first.digest);invalid=true;
    await expect(channel().enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    invalid=false;manifest.channel!.expiresAt=new Date(0).toISOString();
    await expect(channel().enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    delete manifest.channel;
    await expect(channel().enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    expect(checks).toBe(3);
    manifest=release(3,broken);bytes=broken;
    await expect(channel().enable()).rejects.toMatchObject({code:"CROSSDESK_RELEASE_INVALID"});
    expect(checks).toBe(4);
    expect(await Bun.file(active).text()).toBe("working");
    expect(await Bun.file(join(root,"channel.sqlite")).text()).not.toContain("ephemeral");
  }finally{await service.stop(true);rmSync(root,{recursive:true,force:true,maxRetries:5});}
});

if(process.env.MAO_CROSSDESK_PREFLIGHT_HOST){
  // @optional-acceptance requires a staged CrossDesk host release.
  test("the distribution binary can pass preflight without opening a desktop session",{timeout:10000},async()=>{
    const {preflightHost}=await import("../src/crossdesk-release");
    const signal=new AbortController().signal;
    await preflightHost(process.env.MAO_CROSSDESK_PREFLIGHT_HOST!,signal);
    if(process.env.MAO_CROSSDESK_CANDIDATE_MANIFEST){
      const raw=await Bun.file(process.env.MAO_CROSSDESK_CANDIDATE_MANIFEST).text();
      const manifest=JSON.parse(raw);
      expect(new TextDecoder().decode(canonicalBytes(manifest))).toBe(raw);
      const keys=generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
      const signature=sign(null,canonicalBytes(manifest),createPrivateKey(keys.privateKey)).toString("base64");
      const root=mkdtempSync(join(tmpdir(),"crossdesk-release-check-"));
      const service=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
        const url=new URL(req.url);
        if(url.pathname==="/manifest")return Response.json({manifest,signature,url:url.origin+"/component"});
        return new Response(await Bun.file(process.env.MAO_CROSSDESK_PREFLIGHT_HOST!).arrayBuffer());
      }});
      try {
        const {hostRelease}=await import("../src/crossdesk-release");
        const key=join(root,"public.pem");
        writeFileSync(key,keys.publicKey);
        const installed=await hostRelease(root,{MAO_CROSSDESK_PUBLIC_KEY:key,MAO_CROSSDESK_MANIFEST:service.url.origin+"/manifest"}).enable();
        expect(digestBytes(new Uint8Array(await Bun.file(installed).arrayBuffer()))).toBe(manifest.digest);
      } finally {await service.stop(true);rmSync(root,{recursive:true,force:true,maxRetries:5});}
    }
    if(process.env.MAO_CROSSDESK_TEST_HOST)await expect(preflightHost(process.env.MAO_CROSSDESK_TEST_HOST,signal)).rejects.toThrow();
  });
}
