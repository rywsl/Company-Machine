import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserPerceptionPool, type PerceptionAttachment } from "./browser-perception";
import type { BrowserActionResult } from "./managed-browser";
import { DesktopPerceptionPool } from "./desktop-perception";
import { randomUuid } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import type { FrameConsumer } from "./browser-projection";
import { captchaCoordinateSpace, type CaptchaCoordinateSpace, type CaptchaScan } from "./browser-captcha";

export type VisualCapture = {
  bytes: Uint8Array;
  cssWidth: number;
  cssHeight: number;
  originX: number;
  originY: number;
  scrollY: number;
  region?: "captcha";
  captcha?: CaptchaScan;
};
export type VisualSource = {
  check(background?: true):Promise<void>;
  currentDocument?():Promise<string>;
  snapshot?():Promise<{page:BrowserActionResult; document:string; layout?:readonly number[]}>;
  capture(background?: true, purpose?: "perception"):Promise<Uint8Array>;
  captureWithCaptcha?(options?: { region?: "captcha" }):Promise<VisualCapture>;
  subscribe(consumer:FrameConsumer,signal:AbortSignal):Promise<unknown>;
  onAccessChange(recheck:()=>void):()=>void;
};
export type BrowserScreenshot = {
  path:string; mediaType:"image/png"; width:number; height:number;
  captcha?: CaptchaScan; coordinateSpace?: CaptchaCoordinateSpace;
};

type Notice = {id:string;watchId:string;message:string};
type Watch = {source:VisualSource; controller:AbortController; seq:number; notices:Notice[];
  waiters:Set<()=>void>; checking?:Promise<void>; unsubscribe:()=>void; timer?:ReturnType<typeof setTimeout>};
const ended=()=>new FactoryError("BROWSER_WATCH_ENDED","图形监听已结束或授权已撤销");

// This directory belongs to one Operator attempt and is mounted read-only in its sandbox.
// The program runs there; the host publishes images and wakeups, never executes guest source.
export class AttemptBrowserVision {
  private readonly directory:string;
  private closed=false;
  private releasePerception?: (handoff: boolean) => void;
  get active() { return !this.closed; }
  // A script handoff rotates the mailbox even when the UnitRun stays the same.
  bindPerception(release: (handoff: boolean) => void) {
    if (this.closed) throw ended();
    this.releasePerception ??= release;
  }
  private readonly watches=new Map<string,Watch>();
  private readonly attach: PerceptionAttachment = (image,width,height)=>({
    path:this.publish(randomUuid()+".png",image),mediaType:"image/png",width,height,
  });
  readonly perception = new BrowserPerceptionPool(this.attach);
  readonly desktop = new DesktopPerceptionPool(this.attach);
  constructor(mailbox:string) {
    this.directory=join(mailbox,"responses","visual");
    mkdirSync(this.directory,{mode:0o755,recursive:true});
  }
  private publish(file:string, value:Uint8Array|string) {
    const path=join(this.directory,file);
    const temp=path+"."+randomUuid();
    if (typeof value==="string") writeFileSync(temp,value,{encoding:"utf8",mode:0o644,flag:"wx"});
    else writeFileSync(temp,value,{mode:0o644,flag:"wx"});
    renameSync(temp,path);
    return "responses/visual/"+file;
  }
  async screenshot(source:VisualSource, file=randomUuid()+".png", valid=()=>true, options:{captcha?:boolean;region?:"captcha"}={}):Promise<BrowserScreenshot> {
    if (this.closed || !valid()) throw ended();
    await source.check();
    const captured = (options.captcha === true && source.captureWithCaptcha)
      ? await source.captureWithCaptcha({ ...(options.region === "captcha" ? { region: "captcha" as const } : {}) })
      : undefined;
    const image=captured?.bytes ?? await source.capture();
    await source.check();
    if (this.closed || !valid()) throw ended();
    const bytes=Buffer.from(image);
    const width=bytes.readUInt32BE(16), height=bytes.readUInt32BE(20);
    const attachment: BrowserScreenshot = {path:this.publish(file,image),mediaType:"image/png",width,height};
    if (captured) {
      attachment.coordinateSpace=captchaCoordinateSpace({
        type:captured.region === "captcha" ? "captcha-region" : "viewport-css",
        originX:captured.originX,originY:captured.originY,scrollY:captured.scrollY,
        cssWidth:captured.cssWidth,cssHeight:captured.cssHeight,imageWidth:width,imageHeight:height,
      });
      if (captured.captcha) attachment.captcha=captured.captcha;
    }
    return attachment;
  }

  async mount(source:VisualSource) {
    const id=randomUuid(), controller=new AbortController();
    await source.check();
    if (this.closed) throw ended();
    const watch:Watch={source,controller,seq:0,notices:[],waiters:new Set(),unsubscribe:()=>{}};
    this.watches.set(id,watch);
    const check=(frame:boolean) => {
      if (controller.signal.aborted) return;
      const run=async()=>{
        await source.check();
        if (controller.signal.aborted) return;
        if (frame) {
          this.publish(id+".json",JSON.stringify({seq:++watch.seq,state:"changed"}));
          for (const wake of [...watch.waiters]) wake();
        }
      };
      return run().catch(()=>this.unmount(id));
    };
    watch.unsubscribe=source.onAccessChange(()=>{void check(false);});
    const activity=()=> {
      if (watch.timer || controller.signal.aborted) return;
      watch.timer=setTimeout(()=>{
        watch.timer=undefined;
        watch.checking ??= Promise.resolve(check(true)).then(()=>undefined).finally(()=>{watch.checking=undefined;});
      },150);
    };
    try {
      this.publish(id+".json",JSON.stringify({seq:0,state:"mounted"}));
      await source.subscribe({frame:activity,ended:()=>this.unmount(id)},controller.signal);
      await source.check();
      if (controller.signal.aborted) throw ended();
      return {watchId:id,events:"responses/visual/"+id+".json",notices:"responses/visual/"+id+".notice.json"};
    } catch(error){this.unmount(id);throw error;}
  }
  async command(op:string,args:Record<string,unknown>) {
    const id=typeof args.watchId==="string" ? args.watchId : "";
    const watch=this.watches.get(id);
    if (op==="browser.watch.unmount") {this.unmount(id);return {stopped:true};}
    const waiting=op==="browser.watch.next" || op==="browser.watch.nextNotice";
    if (waiting && (!watch || this.closed)) return {state:"ended"};
    if (!watch || this.closed) throw ended();
    try {await watch.source.check();} catch(error){this.unmount(id);throw error;}
    if (watch.controller.signal.aborted) throw ended();
    if (waiting) {
      const after=Number(args.after ?? 0), notices=op==="browser.watch.nextNotice";
      if (!Number.isSafeInteger(after) || after<0) throw new FactoryError("BROWSER_WATCH_INVALID","监听游标无效");
      await new Promise<void>(resolve=>{
        const wake=()=>{
          if (!watch.controller.signal.aborted && (notices ? watch.notices.length : watch.seq)<=after) return;
          watch.waiters.delete(wake); resolve();
        };
        watch.waiters.add(wake); wake();
      });
      if (watch.controller.signal.aborted) return {state:"ended"};
      await watch.source.check();
      return notices ? {state:"notice",seq:after+1,notice:watch.notices[after]} : {state:"changed",seq:watch.seq};
    }
    if (op==="browser.watch.frame") return {attachment:await this.screenshot(watch.source,id+".png",()=>!watch.controller.signal.aborted)};
    if (op==="browser.watch.notify" && typeof args.message==="string" && args.message.trim() && args.message.length<=4000) {
      const notice={id:randomUuid(),watchId:id,message:args.message};
      // Each notice survives another notification until this attempt's mailbox is removed.
      this.publish(id+"."+notice.id+".notice.json",JSON.stringify(notice));
      const path=this.publish(id+".notice.json",JSON.stringify(notice));
      watch.notices.push(notice);
      for (const wake of [...watch.waiters]) wake();
      return {notice:path,id:notice.id};
    }
    throw new FactoryError("BROWSER_WATCH_INVALID","监听操作或消息无效");
  }
  private unmount(id:string) {
    const watch=this.watches.get(id);
    if (!watch) return;
    this.watches.delete(id);
    watch.unsubscribe(); clearTimeout(watch.timer); watch.controller.abort();
    for (const wake of [...watch.waiters]) wake();
    this.publish(id+".json",JSON.stringify({seq:++watch.seq,state:"ended"}));
  }
  close(handoff = false) {
    if (this.closed) return;
    this.closed=true;
    this.releasePerception?.(handoff);
    this.perception.close();
    this.desktop.close();
    for (const id of this.watches.keys()) this.unmount(id);
  }
}
