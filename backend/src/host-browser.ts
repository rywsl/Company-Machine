import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { locateChrome } from "./chrome-locate";
import { record, requireExecution } from "./execution-model";
import type { HostHandler, HostServiceContext } from "./host-service";
import { FactoryError } from "./legacy/errors";
import { randomUuid, SystemClock } from "./legacy/foundation";
import { ManagedBrowser } from "./managed-browser";
import { browserAddress } from "./managed-browser-page";

type Marker={selector:string;text:string};
type Check={accountId:string;target:string;marker:Marker};
type Health={state:"verified"|"missing"|"unknown"};
const unknown:Health={state:"unknown"};
const active=new Set<string>();
function allowed(value:unknown):asserts value {
  requireExecution(value,"HOST_BROWSER_FORBIDDEN","本机未授权此浏览器检查");
}
async function approved(context:HostServiceContext):Promise<Check> {
  try {
    const path=join(context.root,"browser.json");
    const info=await lstat(path);
    allowed(info.isFile()&&info.size<=65536);
    const registry=JSON.parse(await readFile(path,"utf8"));
    allowed(record(registry)&&Object.hasOwn(registry,context.resourceId));
    return approvedBrowser(registry[context.resourceId],context);
  } catch {throw new FactoryError("HOST_BROWSER_FORBIDDEN","本机未授权此浏览器检查");}
}
export function approvedBrowser(item:unknown,context:HostServiceContext):Check {
    allowed(record(item)&&item.scope===context.scope&&item.hostId===context.hostId
      &&(item.enabled===undefined||item.enabled===true)
      &&Object.keys(item).every(key=>["enabled","scope","hostId","accountId","target","marker"].includes(key)));
    const {accountId,target,marker}=item;
    allowed(typeof accountId==="string"&&/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(accountId));
    allowed(typeof target==="string"&&target.startsWith("https://")&&!/[?#]/.test(target)&&browserAddress(target)===target);
    allowed(record(marker)&&typeof marker.selector==="string"&&/^#[a-zA-Z][\w-]{0,95}$/.test(marker.selector)
      &&typeof marker.text==="string"&&marker.text.trim().length>0&&marker.text.length<=160&&!/[\x00-\x1f]/.test(marker.text));
    return {accountId,target,marker:{selector:marker.selector,text:marker.text}};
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
  allowed(record(input)&&Object.keys(input).length===1&&input.operation==="browser.check");
  signal.throwIfAborted();
  const config=await approved(context);
  const {accountId,target,marker}=config;
  const root=resolve(context.root,"browser");
  if(active.has(root)) return unknown;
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
    const chrome=new ManagedBrowser({root,clock,executable:locateChrome()});
    if(!chrome.hasAccount(accountId)) return {state:"missing"};
    signal.throwIfAborted();
    browser=chrome;
    chrome.setEnabled(true);
    const deadline=clock.monotonic()+30;
    while(chrome.status().state!=="ready") {
      signal.throwIfAborted();
      if(chrome.status().state==="failed"||clock.monotonic()>deadline) return unknown;
      await clock.sleep(0.1);
    }
    const stillApproved=async()=>JSON.stringify(await approved(context))===JSON.stringify(config);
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
    return unknown;
  } finally {
    if(tabId) await browser?.closeTab(accountId,tabId).catch(()=>undefined);
    await browser?.close().catch(()=>undefined);
    active.delete(root);
  }
};
