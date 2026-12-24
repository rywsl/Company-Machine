import { ChromeSession } from "./chrome-session";
import type { BrowserDriver } from "./browser-runtime";
import { SystemClock } from "./legacy/foundation";
import { requireExecution } from "./execution-model";
import { browserPageAction } from "./managed-browser-page";

export type Marker={selector:string;text:string};
export type BrowserRule={
  accountId:string;target:string;marker:Marker;
  submit?:{button:Marker;post:string;confirmed:Marker};
};
export type BrowserStartSettings={driver?:BrowserDriver;cloakRoot?:string;connectUrl?:string};
function allowed(value:unknown):asserts value {
  requireExecution(value,"HOST_BROWSER_FORBIDDEN","浏览器操作未获许可或未能核对结果");
}

/** One fresh tab. Only one main-document read and at most one owner-approved
 * native form submission. No controller input becomes a browser command. */
export async function runBrowserRule(profile:string,executable:string|undefined,rule:BrowserRule,signal:AbortSignal,
  authorize:()=>Promise<void>,settings:BrowserStartSettings={}) {
  const clock=new SystemClock();
  const chrome=await ChromeSession.start(executable,profile,clock,{native:false,signal,...settings});
  const origin=new URL(rule.target).origin;
  let stop:(()=>void)|undefined;
  try {
    const {targetId}=await chrome.send("Target.createTarget",{url:"about:blank"});
    const {sessionId}=await chrome.send("Target.attachToTarget",{targetId,flatten:true});
    const send=(method:string,args:Record<string,unknown>={})=>chrome.send(method,args,sessionId);
    await send("Page.enable");
    await send("Network.enable");
    await send("Network.setCacheDisabled",{cacheDisabled:true});
    await send("Network.setBypassServiceWorker",{bypass:true});
    await send("Emulation.setScriptExecutionDisabled",{value:true});
    await chrome.send("Browser.setDownloadBehavior",{behavior:"deny"});
    const {frameTree}=await send("Page.getFrameTree");
    const main=frameTree.frame.id;
    let allowGet=true,allowPost=false,submitted=false,failed=false,loaded="";
    stop=chrome.onEvent((method,p,sid)=>{
      if(sid!==sessionId)return;
      if(method==="Network.responseReceived"&&p.type==="Document"&&p.frameId===main){
        if(p.response.status>=200&&p.response.status<300)loaded=p.response.url;
        else failed=true;
      }
      if(method!=="Fetch.requestPaused")return;
      const requestId=p.requestId;
      const document=p.frameId===main&&p.resourceType==="Document";
      const read=document&&allowGet&&p.request.method==="GET"&&p.request.url===rule.target;
      const write=document&&allowPost&&p.request.method==="POST"&&p.request.url===rule.submit?.post;
      if(!read&&!write) {
        if(document)failed=true;
        void send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"}).catch(()=>undefined);
        return;
      }
      allowGet=allowPost=false;
      void authorize().then(async()=>{
        signal.throwIfAborted();
        allowed(!failed);
        if(write)submitted=true;
        await send("Fetch.continueRequest",{requestId});
      }).catch(()=>{
        failed=true;
        void send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"}).catch(()=>undefined);
      });
    });
    await send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    const check=async(target:string,marker:Marker)=>{
      const deadline=clock.monotonic()+8;
      while(clock.monotonic()<deadline) {
        signal.throwIfAborted();
        allowed(!failed);
        if(loaded===target) {
          const {frameTree}=await send("Page.getFrameTree");
          const frame=frameTree.frame;
          if(frame.id===main&&frame.url===target&&!frame.urlFragment) {
            const result=await browserPageAction(chrome,sessionId,{type:"probe",condition:{...marker,origin,exactUrl:target,exactText:true}},[origin]);
            if(result.matches&&!result.captcha?.found)return true;
            const {result:ready}=await send("Runtime.evaluate",{expression:"document.readyState",returnByValue:true});
            if(ready.value==="complete")return false;
          }
        }
        await clock.sleep(0.1);
      }
      return false;
    };
    signal.throwIfAborted();
    const page=await send("Page.navigate",{url:rule.target});
    allowed(!page.errorText);
    const verified=await check(rule.target,rule.marker);
    if(!rule.submit)return {state:verified?"verified":"unknown"};
    const {button,post,confirmed}=rule.submit;
    allowed(verified&&await check(rule.target,button));
    // A button must belong to a native same-tab form. Popup targets, links,
    // script handlers and caller-supplied form fields are never accepted.
    const {executionContextId}=await send("Page.createIsolatedWorld",{frameId:main,worldName:"mao-owner"});
    const inspected=await send("Runtime.callFunctionOn",{executionContextId,returnByValue:true,
      functionDeclaration:`function(selector,post){
        const buttons=document.querySelectorAll(selector),button=buttons[0],form=button?.form;
        return buttons.length===1&&button instanceof HTMLButtonElement&&button.type==="submit"&&!button.disabled
          &&form?.method==="post"&&form.action===post&&(!form.target||form.target==="_self")
          &&!button.hasAttribute("formtarget")&&!button.hasAttribute("formaction")&&!button.hasAttribute("formmethod")
          &&!document.querySelector("base[target],input[type=file],input[type=password]");
      }`,arguments:[{value:button.selector},{value:post}]});
    allowed(inspected.result?.value===true);
    await authorize();
    loaded="";
    allowPost=true;
    await browserPageAction(chrome,sessionId,{type:"click",selector:button.selector},[origin],1,false,false,async frame=>{
      signal.throwIfAborted();
      allowed(frame.url===rule.target&&!frame.urlFragment&&!failed);
    });
    allowed(await check(post,confirmed)&&submitted&&!failed);
    return {state:"confirmed"};
  } finally {
    await chrome.close().catch(()=>undefined);
    stop?.();
  }
}
