import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canonicalBytes, digestBytes, FakeClock } from "../src/legacy/foundation";
import { CrossDeskRelease, crossDeskProtocol, type HostRelease } from "../src/crossdesk-release";
import { LocalDesktop, type DesktopCommand } from "../src/crossdesk-local";
import { WorkbenchViewer } from "../src/browser-socket";
import type { ManagedBrowser } from "../src/managed-browser";
import type { BrowserAuthorizations } from "../src/browser-authorization";

const wait = (ms:number) => new Promise(resolve => setTimeout(resolve,ms));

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
    expect(tab).toMatchObject({desktop:true,title:"Windows"});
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
  test("the fork host captures and changes only the dedicated Windows test window over Bun IPC", {timeout:25_000}, async()=>{
    const fixture = Bun.spawn([process.env.MAO_CROSSDESK_TEST_WINDOW!],{stdin:"ignore",stdout:"pipe",stderr:"inherit"});
    const reader = fixture.stdout.getReader();
    const [hwnd,pid,created] = new TextDecoder().decode((await reader.read()).value).trim().split(" ");
    const desktop = new LocalDesktop({enable:async()=>process.env.MAO_CROSSDESK_TEST_HOST!,disable(){}}, path=>{
      const pipe=startCrossDesk(path);
      return {...pipe,send:(op,args)=>pipe.send(op,op==="bind"?{...args,window:{hwnd:Number(hwnd),pid:Number(pid),created}}:args)};
    });
    try {
      expect(Number(pid)).toBe(fixture.pid);
      await desktop.enable();
      const tab=desktop.tab()!;
      const first=await desktop.frame();
      expect([first.width,first.height]).toEqual([320,160]);
      expect([...first.pixels.slice(0,3)]).toEqual([201,99,18]);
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

test("desktop takeover invalidates the old MCU source and requires a new observation before agent input", async () => {
  const clock = new FakeClock();
  let epoch=1, frame=0, changed=false, revoked=0;
  const ops:string[]=[];
  const send:DesktopCommand = async (op,args)=>{
    if(op==="bind")expect(args.agent).toBe(true);
    if(op==="grant"||op==="pause"){epoch++;frame=0;}
    ops.push(op + (args.actor ? "."+args.actor:""));
    if(op==="capture")return {ok:true,epoch,width:1,height:1,pixels:changed?"AAAAAA==":"AQIDAA==",frame:++frame,format:"bgrx32"};
    return {ok:true,epoch};
  };
  const desktop=new LocalDesktop({enable:async()=>"signed",disable(){}},()=>({
    send,exited:new Promise(()=>{}),close:async()=>{},
  }),clock);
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
