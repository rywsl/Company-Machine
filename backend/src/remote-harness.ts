import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveOfficialHarness, type OfficialProcess, type OfficialSpawn } from "./harness";
import { HarnessTurn, waitForHarness } from "./harness-turn";
import { FactoryError } from "./legacy/errors";
import { redactForemanText } from "./foreman-credentials";
import { attachmentKey } from "./foreman-attachments";
import { randomUuid } from "./legacy/foundation";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import type { EventBus } from "./event-bus";

type ChatInput = {
  role: "foreman" | "operator"; sessionId: string; turnId: string;
  businessSystemId?: string; projectId?: string; runtime: string; model: string; prompt: string;
};
export type RemoteHarnessRun = (request: ChatInput & { claimToken: string; signal: AbortSignal }) =>
  Promise<{ text: string } | undefined>;
export type RemoteHarnessOptions = {
  operatorPlane?: () => Promise<import("./execution-plane").ExecutionPlane>;
  remoteHarness?: RemoteHarnessRun;
  hasRemoteHarness?: (sessionId: string) => Promise<boolean>;
};
type Worker = {root: string; resourceId: string; hostId: string; scope?: string; spawn?: OfficialSpawn};
const payloadKeys = ["role","sessionId","turnId","runtime","model","prompt","businessSystemId","projectId"];
const approvedKeys = ["enabled","hostId","scope","projectId","runtime","model","profile"];
const scopeId = /^[a-zA-Z0-9_][a-zA-Z0-9.:@_-]{0,190}$/;
const maxText = 64 * 1024;
const deny = (): never => { throw new FactoryError("REMOTE_HARNESS_DENIED","远程会话仅允许主机所有者授权的纯文本对话"); };
const unknown = (): never => { throw new FactoryError("REMOTE_HARNESS_UNKNOWN","远程会话结果待核对，不会自动重试"); };
function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value==="object" && !Array.isArray(value);
}
export function safeHarnessText(value: unknown): value is string {
  return typeof value==="string" && Boolean(value.trim()) && Buffer.byteLength(value)<=maxText
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
    && value===redactForemanText(value)
    && !/["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|cookie|authorization|private[_-]?key)["']?\s*[:=]|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(value)
    && !/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer|Basic)\s+[a-z0-9_+/.-]{6,}|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_.-]{8,}|\b(?:vault|secret):\/\/|:\/\/[^\s/]+:[^\s/]+@/i.test(value);
}
const operatorSession = /^operator:[a-zA-Z0-9_][a-zA-Z0-9.:@_-]{0,174}$/;
export function validateHarnessPayload(input: unknown): ChatInput {
  if (!object(input) || Object.keys(input).some(key=>!payloadKeys.includes(key))
    || typeof input.sessionId!=="string" || (input.role==="operator"
      ? !operatorSession.test(input.sessionId) || !input.projectId || !input.businessSystemId
      : input.role!=="foreman" || !/^fs-[0-9a-f-]{36}$/.test(input.sessionId))
    || typeof input.turnId!=="string" || !scopeId.test(input.turnId)
    || input.runtime!=="claude-code" || typeof input.model!=="string" || !/^[a-zA-Z0-9][\w.-]{0,127}$/.test(input.model)
    || !safeHarnessText(input.prompt) || /^\s*\//.test(input.prompt)
    || [input.businessSystemId,input.projectId].some(id=>id!==undefined && (typeof id!=="string" || !scopeId.test(id)))) return deny();
  return input as ChatInput;
}

function approvedProfile(input: ChatInput,opts: Worker) {
  const root=realpathSync(opts.root);
  const policy=join(root,"harness.json");
  const info=lstatSync(policy);
  if (!info.isFile() || info.size>64*1024 || realpathSync(policy)!==policy || opts.resourceId!=="harness:"+input.sessionId) return deny();
  const config:unknown=JSON.parse(readFileSync(policy,"utf8"));
  if (!object(config) || !Object.hasOwn(config,opts.resourceId)) return deny();
  const row=config[opts.resourceId];
  const scope=input.businessSystemId??"factory";
  const approval=approvedHarness(row,{...opts,root,scope});
  if (opts.scope!==undefined && opts.scope!==scope || approval.projectId!==input.projectId
    || approval.runtime!==input.runtime || approval.model!==input.model) return deny();
  return {profile:approval.profile,root};
}

export function approvedHarness(row:unknown,opts:Worker) {
  const {root}=opts;
  if (!object(row) || Object.keys(row).some(key=>!approvedKeys.includes(key))
    || !/^harness:fs-[0-9a-f-]{36}$/.test(opts.resourceId)
      && !(opts.resourceId.startsWith("harness:") && operatorSession.test(opts.resourceId.slice(8)) && row.projectId && opts.scope)
    || row.enabled!==true || row.hostId!==opts.hostId || row.scope!==opts.scope
    || row.projectId!==undefined && (typeof row.projectId!=="string" || !scopeId.test(row.projectId))
    || row.runtime!=="claude-code" || typeof row.model!=="string" || !/^[a-zA-Z0-9][\w.-]{0,127}$/.test(row.model)
    || typeof row.profile!=="string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(row.profile)) return deny();
  const profile=join(root,"harness-profiles",row.profile);
  if (!lstatSync(profile).isDirectory() || realpathSync(profile)!==profile) return deny();
  // Only a dedicated file-backed Claude login is supported. An ambiguous
  // keychain fallback or a symlink into the user's normal home is not a grant.
  const login=join(profile,".credentials.json");
  const stat=lstatSync(login);
  if (!stat.isFile() || stat.size===0 || realpathSync(login)!==login || stat.nlink!==1 ||
    process.platform!=="win32" && (stat.mode&0o077)!==0) return deny();
  return {profile,projectId:row.projectId,runtime:row.runtime,model:row.model};
}

async function limitedOutput(stream: ReadableStream<Uint8Array>,capture: boolean) {
  const reader=stream.getReader();
  let size=0;
  const parts:Uint8Array[]=[];
  try {
    for (;;) {
      const part=await reader.read();
      if (part.done) return capture?Buffer.concat(parts).toString("utf8"):"";
      size+=part.value.length;
      if (size>256*1024) return unknown();
      if (capture) parts.push(part.value);
    }
  } finally { reader.releaseLock(); }
}

// Only the node resolves an executable and local login. There is no request
// parameter for argv, launch directory, environment, endpoint, key or mailbox.
const localChatProcess: OfficialSpawn = (argv,options) => {
  let executable=Bun.which(argv[0]);
  if (process.platform==="win32" && executable?.toLowerCase().endsWith(".cmd")) {
    // npm also distributes a native executable next to its shim.
    const binary=join(dirname(executable),"node_modules","@anthropic-ai","claude-code","bin","claude.exe");
    if (!lstatSync(binary).isFile() || realpathSync(binary)!==binary) return deny();
    executable=binary;
  }
  if (!executable || process.platform==="win32" && !/\.exe$/i.test(executable)) return deny();
  const processHandle=Bun.spawn([executable,...argv.slice(1)],{
    cwd:options.cwd,env:options.env,stdin:"pipe",stdout:"pipe",stderr:"pipe",
  });
  const stdin=processHandle.stdin;
  if (!stdin) { processHandle.kill(); return unknown(); }
  return {
    stdout:processHandle.stdout,stderr:processHandle.stderr,exited:processHandle.exited,
    stdin:{write(data){stdin.write(data);},async end(){await stdin.end();}},
    kill(){processHandle.kill();},
  } satisfies OfficialProcess;
};

export async function executeRemoteHarness(input: unknown,signal:AbortSignal,opts:Worker): Promise<{text:string}> {
  const chat=validateHarnessPayload(input);
  let profile:string,root:string;
  try { ({profile,root}=approvedProfile(chat,opts)); } catch { return deny(); }
  const runtime=resolveOfficialHarness(chat.runtime);
  if (!runtime || runtime.id!=="claude-code" || signal.aborted) return deny();
  const argv=[runtime.executable,"--print","--model",chat.model,"--output-format","json","--max-turns","1",
    "--tools","","--restricted","--permission-mode","dontAsk","--disable-slash-commands","--strict-mcp-config",
    "--mcp-config",'{"mcpServers":{}}',"--no-session-persistence","--setting-sources","","--safe-mode",
    "--settings",'{"disableAllHooks":true}'];
  const folder=join(root,"harness-turns");
  mkdirSync(folder,{recursive:true,mode:0o700});
  if(realpathSync(folder)!==folder) return deny();
  const cwd=mkdtempSync(join(folder,"chat-"));
  const env:Record<string,string>={HOME:cwd,USERPROFILE:cwd,TMPDIR:cwd,TEMP:cwd,TMP:cwd,
    CLAUDE_CONFIG_DIR:profile,DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"};
  for(const key of ["SystemRoot","LANG","LC_ALL"]) if(process.env[key])env[key]=process.env[key]!;
  const turn=new HarnessTurn();
  const stopped=AbortSignal.any([signal,AbortSignal.timeout(180_000)]);
  const abort=()=>{void turn.close().catch(()=>undefined);};
  stopped.addEventListener("abort",abort,{once:true});
  try {
    stopped.throwIfAborted();
    const child=await turn.wait(Promise.resolve(turn.ownCliProcess(opts.spawn??localChatProcess)(argv,{cwd,env,stdin:"pipe",stdout:"pipe"})));
    if (!child.stdin?.end || !child.exited) return unknown();
    const stdin=child.stdin;
    const [stdout,,status]=await waitForHarness(Promise.all([
      limitedOutput(child.stdout,true),child.stderr?limitedOutput(child.stderr,false):Promise.resolve(""),child.exited,
      (async()=>{await stdin.write(new TextEncoder().encode(chat.prompt));await stdin.end!();})(),
    ]),stopped);
    const data=JSON.parse(stdout);
    if(stopped.aborted || status!==0 || !object(data) || data.type!=="result" || data.subtype!=="success" ||
      data.is_error!==false || data.num_turns!==1 || !safeHarnessText(data.result)) return unknown();
    // Revocation while the CLI was busy also blocks disclosure of its answer.
    if(approvedProfile(chat,opts).profile!==profile) return unknown();
    return {text:data.result};
  } catch { return unknown(); }
  finally {
    stopped.removeEventListener("abort",abort);
    await turn.close().catch(()=>undefined);
    rmSync(cwd,{recursive:true,force:true,maxRetries:3});
  }
}

class RemoteTurn extends HarnessTurn {
  readonly controller=new AbortController();
  override close() { this.controller.abort(); return super.close(); }
}

type Dispatch = RemoteHarnessOptions & {
  store:SqliteStore|AsyncBusinessStore; events?:EventBus; id:string; session?:string;
  runtime:string; model:string; stopped:()=>boolean;
  register:(turn:HarnessTurn,claimToken:string)=>void; unregister:()=>void;
};
export async function dispatchRemoteConversation(options:Dispatch):Promise<boolean> {
  const {store,events,id,session}=options;
  if (!session?.startsWith("fs-") || !options.hasRemoteHarness || !await options.hasRemoteHarness(session)) return false;
  if (options.stopped()) return true;
  const token=randomUuid();
  const claimed=await store.claimForemanMessage(id,token);
  if (!claimed) return true;
  const turn=new RemoteTurn();
  options.register(turn,token);
  const lease=setInterval(()=>{
    void Promise.resolve().then(()=>store.touchForemanClaim(id,token)).then(owned=>{if(!owned)return turn.close();})
      .catch(()=>turn.close());
  },10_000);
  let attempted=false;
  try {
    if (options.stopped()) return true;
    const source=await store.db.query<{role:string;body:string;metadata:string}>(
      "SELECT role,body,metadata FROM business_talk_messages WHERE id=?").get(claimed.messageId);
    const meta=source && JSON.parse(source.metadata);
    const allowed=["foreman_session_id","inbox_id","business_system_id","project_id","foreman_mode"];
    if (!options.remoteHarness || source?.role!=="user" || !object(meta) || meta.foreman_session_id!==session || meta.inbox_id!==id
      || meta.foreman_mode!==undefined && meta.foreman_mode!=="default" || Object.keys(meta).some(key=>!allowed.includes(key))
      || await store.getPlatformRecord(attachmentKey(id))) deny();
    const request=validateHarnessPayload({role:"foreman",sessionId:session,turnId:id,runtime:options.runtime,model:options.model,
      businessSystemId:meta.business_system_id,projectId:meta.project_id,prompt:source!.body});
    if (!await store.ownsForemanClaim(id,token) || turn.controller.signal.aborted) return true;
    attempted=true;
    const result=await turn.wait(options.remoteHarness!({...request,claimToken:token,signal:turn.controller.signal}));
    if (!result || !safeHarnessText(result.text)) unknown();
    if (options.stopped() || turn.controller.signal.aborted || !await store.ownsForemanClaim(id,token)) return true;
    const metadata={source:"remote-harness",harness:options.runtime};
    if ("finishForemanTurn" in store) {
      for (const event of store.finishForemanTurn(id,{claimToken:token,businessStatus:"no_change",
        reply:{body:result!.text,metadata}})) events?.notifyCommitted(event);
    } else await store.replyForemanMessage(id,result!.text,metadata,token,"no_change");
  } catch {
    const reason=attempted?"REMOTE_HARNESS_UNKNOWN 远程会话结果待核对，未在本机重试"
      :"REMOTE_HARNESS_DENIED 仅支持已授权的 Claude Code 纯文本会话，请检查模型、登录和消息内容";
    if ("finishForemanTurn" in store) {
      const event=store.failForemanMessage(id,{sessionId:session,harness:options.runtime,reason},token);
      if (event) events?.notifyCommitted(event);
    } else await store.failForemanMessage(id,reason,token);
  } finally {
    clearInterval(lease);
    options.unregister();
    await turn.close();
  }
  return true;
}
