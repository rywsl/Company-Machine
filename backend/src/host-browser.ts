import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { resolveChrome } from "./chrome-install";
import { browserRuntimeSettings } from "./browser-runtime";
import { browserAction, browserRoute, record, requireExecution } from "./execution-model";
import type { HostHandler, HostServiceContext } from "./host-service";
import { FactoryError } from "./legacy/errors";
import { randomUuid, SystemClock } from "./legacy/foundation";
import { ManagedBrowser } from "./managed-browser";
import { browserAddress } from "./managed-browser-page";
import { runBrowserRule, type BrowserRule, type Marker } from "./host-browser-action";

type Health={state:"verified"|"missing"|"unknown"};
const unknown:Health={state:"unknown"};
const active=new Set<string>();
function allowed(value:unknown):asserts value {
  requireExecution(value,"HOST_BROWSER_FORBIDDEN","本机未授权此浏览器检查");
}
async function approved(context:HostServiceContext):Promise<BrowserRule> {
  try {
    const path=join(context.root,"browser.json");
    const info=await lstat(path);
    allowed(info.isFile()&&info.size<=65536);
    const registry=JSON.parse(await readFile(path,"utf8"));
    allowed(record(registry)&&Object.hasOwn(registry,context.resourceId));
    return approvedBrowser(registry[context.resourceId],context);
  } catch {throw new FactoryError("HOST_BROWSER_FORBIDDEN","本机未授权此浏览器检查");}
}
function marker(value:unknown):Marker {
  allowed(record(value)&&Object.keys(value).length===2&&typeof value.selector==="string"&&/^#[a-zA-Z][\w-]{0,95}$/.test(value.selector)
    &&typeof value.text==="string"&&value.text.trim().length>0&&value.text.length<=160&&!/[\x00-\x1f]/.test(value.text));
  return {selector:value.selector,text:value.text};
}
function address(value:unknown):string {
  allowed(typeof value==="string"&&value.startsWith("https://")&&!/[?#]/.test(value)&&browserAddress(value)===value);
  return value;
}
export function approvedBrowser(item:unknown,context:HostServiceContext):BrowserRule {
  const route=browserRoute(context.resourceId);
  const fields=["enabled","scope","hostId","accountId","target","marker"];
  if(route?.type==="submit")fields.push("submit");
  allowed(record(item)&&item.scope===context.scope&&item.hostId===context.hostId
    &&(route?item.enabled===true:browserAction(context.resourceId)==="browser.check"&&(item.enabled===undefined||item.enabled===true))
    &&Object.keys(item).every(key=>fields.includes(key)));
  const {accountId,submit}=item;
  allowed(typeof accountId==="string"&&/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(accountId));
  const target=address(item.target);
  const config:BrowserRule={accountId,target,marker:marker(item.marker)};
  if(route?.type==="submit") {
    allowed(record(submit)&&Object.keys(submit).length===3);
    const post=address(submit.post);
    allowed(new URL(post).origin===new URL(target).origin&&post!==target);
    config.submit={post,button:marker(submit.button),confirmed:marker(submit.confirmed)};
  }
  return config;
}

/** Only an already-open managed tab can be examined. No page text leaves this host. */
export async function checkBrowserMarker(browser:ManagedBrowser,accountId:string,tabId:string,target:string,
  marker:Marker,signal:AbortSignal):Promise<Health> {
  const origin=new URL(target).origin;
  signal.throwIfAborted();
  // Resolve the tab's local session before the passive health check.
  const tab=await browser.observe(accountId,tabId,undefined,{origins:[origin]});
  signal.throwIfAborted();
  if(tab.url!==target) return unknown;
  const health=await browser.sessionHealth(accountId,tabId,origin,{origin,exactUrl:target,selector:marker.selector,
    text:marker.text,exactText:true});
  signal.throwIfAborted();
  return health.state==="verified"?{state:"verified"}:unknown;
}

export const executeHostBrowser:HostHandler=async(input,signal,context)=>{
  const operation=browserAction(context.resourceId);
  allowed(record(input)&&Object.keys(input).length===1&&input.operation===operation);
  const operator=operation==="browser.operator";
  if(operator)allowed(context.authorize);
  signal.throwIfAborted();
  const config=await approved(context);
  const {accountId,target,marker}=config;
  const root=resolve(context.root,"browser");
  if(active.has(root)) {allowed(!operator);return unknown;}
  active.add(root);
  let browser:ManagedBrowser|undefined;
  let tabId:string|undefined;
  try {
    const local=await lstat(root).catch(()=>undefined);
    if(!local) return {state:"missing"};
    if(!local.isDirectory()) return unknown;
    if(!(await lstat(join(root,"accounts.json")).catch(()=>undefined))?.isFile()
      ||!(await lstat(join(root,"profiles")).catch(()=>undefined))?.isDirectory()) return {state:"missing"};
    const profile=join(root,"profiles",createHash("sha256").update(accountId).digest("hex"));
    if(!(await lstat(profile).catch(()=>undefined))?.isDirectory()) return {state:"missing"};
    const clock=new SystemClock();
    const runtime=browserRuntimeSettings();
    if(runtime.connectUrl && (JSON.parse(await readFile(join(root,"accounts.json"),"utf8")) as unknown[]).length>1) return unknown;
    const resolved=runtime.connectUrl?{driver:runtime.driver,connectUrl:runtime.connectUrl,executable:undefined,cloakRoot:undefined}
      :await resolveChrome({driver:runtime.driver,cloakRoot:runtime.cloakRoot});
    const chrome=new ManagedBrowser({root,clock,executable:resolved.executable,driver:runtime.driver,
      cloakRoot:runtime.cloakRoot,connectUrl:runtime.connectUrl});
    if(!chrome.hasAccount(accountId)) return {state:"missing"};
    signal.throwIfAborted();
    const stillApproved=async()=>JSON.stringify(await approved(context))===JSON.stringify(config);
    if(operator) {
      const canonical=await realpath(context.root);
      allowed(await realpath(profile)===join(canonical,"browser","profiles",createHash("sha256").update(accountId).digest("hex")));
      return await runBrowserRule(profile,resolved.executable,config,signal,async()=>{
        await context.authorize!();
        allowed(await stillApproved());
      },{driver:runtime.driver,cloakRoot:runtime.cloakRoot,connectUrl:runtime.connectUrl});
    }
    browser=chrome;
    chrome.setEnabled(true);
    const deadline=clock.monotonic()+30;
    while(chrome.status().state!=="ready") {
      signal.throwIfAborted();
      if(chrome.status().state==="failed"||clock.monotonic()>deadline) return unknown;
      await clock.sleep(0.1);
    }
    if(!await stillApproved()) return unknown;
    signal.throwIfAborted();
    tabId=randomUuid();
    await chrome.openTab(accountId,target,tabId);
    for(let i=0;i<20;i++) {
      const result=await checkBrowserMarker(chrome,accountId,tabId,target,marker,signal);
      if(result.state==="verified") return await stillApproved()?result:unknown;
      await clock.sleep(0.15);
    }
    return unknown;
  } catch {
    signal.throwIfAborted();
    if(operator)throw new FactoryError("HOST_BROWSER_UNCONFIRMED","浏览器操作结果未确认，请核对原请求");
    return unknown;
  } finally {
    if(tabId) await browser?.closeTab(accountId,tabId).catch(()=>undefined);
    await browser?.close().catch(()=>undefined);
    active.delete(root);
  }
};
