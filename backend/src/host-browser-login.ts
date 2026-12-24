import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ChromeSession } from "./chrome-session";
import { resolveChrome } from "./chrome-install";
import { browserRuntimeSettings } from "./browser-runtime";
import { executionId, record, requireExecution } from "./execution-model";
import { approvedBrowser } from "./host-browser";
import { randomUuid, SystemClock } from "./legacy/foundation";
import { ManagedBrowser } from "./managed-browser";

function check(value:unknown):asserts value {
  requireExecution(value,"HOST_BROWSER_FORBIDDEN","请核对本机浏览器登记和专用登录目录");
}
const accountKey=(id:string)=>createHash("sha256").update(id).digest("hex");
const versionFile=(root:string,id:string)=>join(root,"browser","owner-"+accountKey(id)+".json");
async function file(path:string) {
  const info=await lstat(path);
  check(info.isFile()&&info.size<=65536&&await realpath(path)===path);
  return JSON.parse(await readFile(path,"utf8")) as unknown;
}

export async function browserLoginVersion(root:string,accountId:string) {
  const path=versionFile(await realpath(root),accountId);
  const value=await file(path).catch(error=>{
    if(error.code!=="ENOENT")throw error;
  });
  if(value===undefined)return;
  check(record(value)&&value.state==="closed"&&typeof value.version==="string");
  return executionId(value.version);
}

type OpenLogin=(profile:string,target:string,signal:AbortSignal)=>Promise<void>;
const openLogin:OpenLogin=async(profile,target,signal)=>{
  check(ChromeSession.desktopAvailable());
  const clock=new SystemClock();
  const runtime=browserRuntimeSettings();
  const resolved=runtime.connectUrl?{executable:undefined,major:undefined,driver:runtime.driver,cloakRoot:undefined}
    :await resolveChrome({driver:runtime.driver,cloakRoot:runtime.cloakRoot});
  const chrome=await ChromeSession.start(resolved.executable,profile,clock,{native:true,signal,pinnedMajor:resolved.major,
    driver:runtime.driver,cloakRoot:runtime.cloakRoot,connectUrl:runtime.connectUrl});
  try {
    signal.throwIfAborted();
    const pages=await chrome.targets();
    check(pages.every(page=>page.url==="about:blank"));
    const {targetId}=await chrome.send("Target.createTarget",{url:target});
    for(const page of pages)await chrome.send("Target.closeTarget",{targetId:page.targetId});
    await chrome.focusNative(targetId);
    while(chrome.alive&&!signal.aborted)await clock.sleep(0.25);
  } finally {await chrome.close();}
};

/** Local interactive tool. The network executor has no protocol message to
 * create a login window, choose a different address or export profile state. */
export async function loginBrowser(directory:string,id:string,signal:AbortSignal,open:OpenLogin=openLogin) {
  const root=await realpath(directory),resourceId=executionId(id);
  const identity=await file(join(root,"identity.json"));
  const config=await file(join(root,"browser.json"));
  check(record(identity)&&record(config)&&Object.hasOwn(config,resourceId));
  const raw=config[resourceId];
  check(record(raw));
  const policy=approvedBrowser(raw,{root,hostId:executionId(identity.hostId),scope:executionId(raw.scope),resourceId});
  const browserRoot=join(root,"browser");
  const profiles=join(browserRoot,"profiles");
  const profile=join(profiles,accountKey(policy.accountId));
  for(const path of [browserRoot,profiles,profile]) {
    await mkdir(path,{recursive:true,mode:0o700});
    check((await lstat(path)).isDirectory()&&await realpath(path)===path);
  }
  const registry=join(browserRoot,"accounts.json");
  const stat=await lstat(registry).catch(error=>{if(error.code!=="ENOENT")throw error;});
  check(!stat||stat.isFile());
  const browser=new ManagedBrowser({root:browserRoot});
  if(!browser.hasAccount(policy.accountId))browser.createAccount({id:policy.accountId,name:"MAO browser"});
  const stamp=versionFile(root,policy.accountId);
  const update=async(state:"interactive"|"closed")=>{
    const version=randomUuid(),temp=stamp+"."+version;
    await writeFile(temp,JSON.stringify({state,version}),{encoding:"utf8",flag:"wx",mode:0o600});
    await rename(temp,stamp);
  };
  signal.throwIfAborted();
  await update("interactive");
  try {await open(profile,policy.target,signal);}
  finally {await update("closed");}
}
