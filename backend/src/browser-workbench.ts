import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import type { SecretProvider } from "./providers";
import { ManagedBrowser } from "./managed-browser";
import { WorkbenchSockets } from "./browser-socket";
import type { BrowserAction, BrowserInput } from "./managed-browser";
import { BrowserAuthorizations, loginSpec } from "./browser-authorization";
import { performBrowserCapability } from "./browser-capabilities";
import { completeBrowserResource, getPendingBusinessResourceSignal } from "./business-resource-grants";
import { webBusinessOrigin } from "./browser-verification";
import { browserHealthOperation, browserHealthTurns, listBrowserHealthTargets } from "./browser-session-health";
import { resourceArgumentError } from "./resource-arguments";

type Store = SqliteStore | AsyncBusinessStore;
type Access = { transaction?: AsyncBusinessStore; afterCommit?: (wake: () => void) => void; admin: boolean; mailbox: boolean; inboxId?: string; canProject: (id: string) => Promise<boolean> | boolean };
const json = (data: unknown, status = 200) => Response.json(data,{status, headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
const denied = () => json({error:"没有此浏览器资源的操作权限"},403);
const workbenchHidden = () => json({code:"BROWSER_WORKBENCH_HIDDEN",error:"浏览器工作台已关闭"},403);
export const browserCallbackPath = "/api/v1/browser/oauth/callback";
export const browserStreamPath = /^\/api\/(?:v1|async)\/browser\/accounts\/[^/]+\/tabs\/[^/]+\/stream$/;
export async function signedInBrowserAccounts(store: Store, chrome: ManagedBrowser) {
  const rows = await store.db.query<{config: string}>("SELECT config FROM browser_authorizations WHERE status='applied'").all();
  const verified = new Set(rows.flatMap(({config}) => {
    const authorization = JSON.parse(config) as {mode: string; accountId: string};
    return authorization.mode === "web" ? [authorization.accountId] : [];
  }));
  return chrome.accounts().filter(account => verified.has(account.id));
}

export class BrowserWorkbench {
  readonly auth: BrowserAuthorizations;
  readonly sockets: WorkbenchSockets;
  private restored: Promise<void>;
  private stopped = false;
  private showWorkbench = false;
  private workbenchProjection = new AbortController();
  private settingsWrites = Promise.resolve();
  constructor(private chrome: ManagedBrowser, private store: Store, private secret: SecretProvider, dispatch: (id:string)=>void,
    private options: {localTest?:boolean; publicOrigin?:string} = {}) {
    this.auth = new BrowserAuthorizations(store,chrome,secret, async (spec,secretRequestId) => {
      const runs = await completeBrowserResource(store,{signalId:spec.signalId,name:spec.name,accountId:spec.accountId,secretRequestId});
      for (const id of runs) dispatch(id);
      const decision = await store.db.query<{status:string; run_status:string}>(`SELECT signal.status,run.status AS run_status
        FROM operator_foreman_signals AS signal JOIN business_resource_resolutions AS r ON r.signal_id=signal.id
        JOIN business_runs AS run ON run.id=signal.run_id WHERE signal.id=? AND r.name=? AND r.resource_id=?`).get(spec.signalId,spec.name,secretRequestId ?? spec.accountId);
      if (!decision || !["queued","acknowledged","resolved"].includes(decision.status)) return "ended";
      if (decision.status === "resolved" && decision.run_status === "paused") return "paused";
      return decision.status === "resolved" ? "resumed" : "waiting";
    },{...options,changed:() => this.sockets.changed(),beforeResume:id => this.sockets.finishAuthorization(id)});
    this.sockets = new WorkbenchSockets(chrome,this.auth,store.clock,() => this.showWorkbench,
      options.publicOrigin && new URL(options.publicOrigin).origin);
    this.restored = Promise.resolve(store.getPlatformRecord("browser.workbench")).then(saved => {
      if (this.stopped) return;
      this.showWorkbench = saved?.value.showWorkbench === true;
      if (saved?.value.enabled === true) chrome.setEnabled(true);
      this.auth.startWatching();
    });
  }
  async close() {
    this.stopped = true;
    this.workbenchProjection.abort();
    this.sockets.close();
    await this.restored;
    await this.settingsWrites;
    await this.auth.close();
    await this.chrome.close();
  }
  onBusinessEvent(event: { type: string; data: unknown }) {
    if (this.stopped) return;
    if (["business-run.cancelled","business.run.cancelled","business.resource.revoked"].includes(event.type) ||
      (["human-action.created","human-action.updated"].includes(event.type) && (event.data as {kind?:string} | null)?.kind === "browser_authorization")) {
      this.sockets.changed();
      this.auth.startWatching();
    }
  }
  private status() {
    return { ...this.chrome.status(), showWorkbench: this.showWorkbench };
  }
  private saveSettings(patch: {enabled?: boolean; showWorkbench?: boolean}, origin: string) {
    const update = this.settingsWrites.then(async () => {
      if (this.stopped) throw Error("工作台正在关闭");
      const saved = await this.store.getPlatformRecord("browser.workbench");
      await this.store.setPlatformRecord("browser.workbench", {
        enabled: saved?.value.enabled === true,
        showWorkbench: saved?.value.showWorkbench === true,
        origin: patch.enabled === undefined && typeof saved?.value.origin === "string" ? saved.value.origin : origin,
        ...patch,
      });
      if (this.stopped) return this.status();
      if (patch.showWorkbench !== undefined && patch.showWorkbench !== this.showWorkbench) {
        this.showWorkbench = patch.showWorkbench;
        if (this.showWorkbench) this.workbenchProjection = new AbortController();
        else this.workbenchProjection.abort();
        this.sockets.changed();
      }
      if (patch.enabled !== undefined) {
        this.chrome.setEnabled(patch.enabled);
        if (patch.enabled) this.auth.startWatching();
      }
      return this.status();
    });
    this.settingsWrites = update.then(() => undefined, () => undefined);
    return update;
  }
  async callback(request: Request) {
    try {
      const ok = request.method === "GET" && await this.auth.callback(new URL(request.url));
      return new Response(ok ? "授权已完成，可以返回工作台。" : "授权未完成或已过期。", {status:ok ? 200 : 400,
        headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store","referrer-policy":"no-referrer","content-security-policy":"default-src 'none'" }});
    } catch { return json({error:"授权服务暂不可用"},503); }
  }
  async handle(request: Request, access: Access): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/(?:v1|async)\/browser\/?/, "").split("/").filter(Boolean);
    const [op,id,sub,tabId,action] = path;
    const method = request.method;
    const browserOrigin=request.headers.get("origin");
    const proxied=browserOrigin !== null && browserOrigin !== url.origin;
    if (proxied && !(this.options.publicOrigin && browserOrigin === new URL(this.options.publicOrigin).origin &&
        (process.env.MAO_AUTH_TOKEN?.trim() || process.env.MAO_AUTH_SCOPES_JSON?.trim()) &&
        request.headers.get("authorization")?.startsWith("Bearer "))) return denied();
    const ticketOrigin=browserOrigin ?? url.origin;
    const body = async (): Promise<Record<string,unknown>> => {
      if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) throw Error("需要 JSON 请求");
      const data = await request.json();
      if (!data || Array.isArray(data) || typeof data !== "object") throw Error("需要 JSON 对象");
      return data as Record<string,unknown>;
    };
    try {
      await this.restored;
      if (op === "authorizations") {
        if (!id && method === "POST") {
          if (!access.admin && !access.mailbox) return denied();
          const stored = await (access.transaction ?? this.store).getPlatformRecord("browser.workbench");
          const origin = this.options.publicOrigin ?? (access.mailbox && typeof stored?.value.origin === "string" ? stored.value.origin : url.origin);
          const payload = await body();
          const invalid = resourceArgumentError("browser.authorization.start", payload);
          if (invalid) return json(invalid,400);
          let spec;
          try {
            spec = loginSpec(payload,new URL(browserCallbackPath,origin).href,this.options.localTest);
          } catch {
            return json({code:"BROWSER_AUTHORIZATION_INVALID",error:"请检查授权地址和登录验证规则"},400);
          }
          const signal = await getPendingBusinessResourceSignal((access.transaction ?? this.store).db,spec.signalId);
          if (!signal || ((access.mailbox || access.inboxId) && signal.foreman_inbox_id !== access.inboxId) || signal.project_id !== spec.projectId || !await access.canProject(spec.projectId)) {
            return access.mailbox ? json({code:"RESOURCE_SIGNAL_UNAVAILABLE",error:"本轮没有此资源申请"},403) : denied();
          }
          if (!signal.names.includes(spec.name)) return access.mailbox ? json({code:"RESOURCE_NAME_INVALID",error:"资源名与本轮申请不匹配"},403) : denied();
          if (signal.operatorLogin) return json({code:"BROWSER_AUTHORIZATION_ALREADY_REQUESTED",error:"本次申请已有浏览器授权卡"},409);
          if (signal.ordinary) {
            if (!access.mailbox || signal.foreman_status !== "claimed" || spec.mode !== "web") return denied();
            const store = access.transaction ?? this.store;
            if ((await store.getProject(spec.projectId))?.businessSystemId !== signal.business_system_id) return denied();
            const db = store.db;
            const decided = await db.query("SELECT 1 FROM business_resource_resolutions WHERE signal_id=?").get(signal.id);
            const ticket = await db.query<{config:string}>("SELECT config FROM browser_authorizations WHERE id=?").get(signal.id);
            if (decided || (ticket && ticket.config !== JSON.stringify(spec))) {
              return json({code:"BROWSER_AUTHORIZATION_ALREADY_REQUESTED",error:"本次申请已有授权或其他资源绑定"},409);
            }
          }
          if (!this.chrome.hasAccount(spec.accountId)) {
            if (typeof payload.accountName !== "string" || !payload.accountName.trim()) return json({code:"BROWSER_ACCOUNT_NAME_REQUIRED",error:"新账号需要提供名称"},400);
            this.chrome.createAccount({id:spec.accountId,name:payload.accountName});
          }
          return json(await this.auth.start(spec,access.transaction,access.afterCommit,signal.ordinary),201);
        }
        const listing = !id && method === "GET";
        if (listing || sub === "health") {
          if (!listing && (method !== "POST" || path.length !== 3 || !/^[\w-]{1,96}$/.test(id))) return denied();
          const turn = browserHealthTurns.get(request);
          if (access.mailbox ? !turn || !access.inboxId || turn.inboxId !== access.inboxId : !access.admin) return denied();
          const input = listing ? Object.fromEntries(url.searchParams) : await body();
          const projectId = input.projectId;
          if (typeof projectId !== "string" || !await access.canProject(projectId) || (turn && turn.projectId !== projectId)) return denied();
          const store = access.transaction ?? this.store;
          const systemId = (await store.getProject(projectId))?.businessSystemId;
          if (!systemId || (turn && turn.systemId !== systemId)) return denied();
          if (listing) {
            const name = url.searchParams.get("name") ?? undefined;
            const after = url.searchParams.get("after") ?? "";
            if (after.length > 96 || (name !== undefined && (!name.trim() || name.length > 96))) return json({error:"查询参数无效"},400);
            return json(await listBrowserHealthTargets(store.db,this.chrome,projectId,systemId,after,name));
          }
          const result = await browserHealthOperation(store.db,this.chrome,id,projectId,systemId,input);
          if (result === "denied") return denied();
          if (result === "invalid") return json({code:"BROWSER_HEALTH_RULE_INVALID",error:"请检查在线检查规则与授权站点"},400);
          return json(result);
        }
        if (!id) return json({error:"找不到授权事项"},404);
        if ((sub === "cancel" || sub === "confirm-login") && !tabId && method === "POST" &&
            (!access.admin || access.mailbox || !/^[\w-]{1,96}$/.test(id))) return denied();
        if (sub === "status-ticket" && !tabId && method === "POST") {
          if (access.mailbox || !/^[\w-]{1,96}$/.test(id)) return denied();
          const readStatus = () => this.auth.cardStatus(id, access.canProject, access.admin);
          if (!await readStatus()) return denied();
          const ticket = this.sockets.authorizationTicket(ticketOrigin, readStatus);
          return ticket ? json(ticket) : json({error:"授权状态正在重新连接"},503);
        }
        const row = await (access.transaction ?? this.store).db.query<{config:string; status:string; tab_id:string; expires:string}>("SELECT config,status,tab_id,expires FROM browser_authorizations WHERE id=?").get(id);
        if (!row) return json({error:"找不到授权事项"},404);
        const spec = JSON.parse(row.config);
        if (!await access.canProject(spec.projectId)) return denied();
        if (sub === "confirm-login" && !tabId && method === "POST") {
          if (Object.keys(await body()).length) return json({error:"此操作只接受空 JSON 对象"},400);
          const result = await this.auth.confirmLogin(id,spec.projectId);
          if (result === "denied") return denied();
          if (result === "conflict") return json({code:"BROWSER_LOGIN_NOT_CONFIRMABLE",error:"请在此授权关联的业务页面确认登录"},409);
          return json({confirmed:true});
        }
        if (sub === "cancel" && !tabId && method === "POST") {
          if (Object.keys(await body()).length) return json({error:"此操作只接受空 JSON 对象"},400);
          const result = await this.auth.cancel(id,spec.projectId,"human");
          if (result === "denied") return denied();
          if (result === "conflict") return json({code:"BROWSER_AUTHORIZATION_ENDED",error:"授权事项已结束或正在完成"},409);
          return json({status:"cancelled"});
        }
        if ((sub === "focus" || sub === "return" || sub === "workbench-ticket" || sub === "open-verification" || sub === "verification") && !tabId && method === "POST") {
          const configure = sub === "verification";
          if (!/^[\w-]{1,96}$/.test(id) || (configure ? !access.admin && !access.mailbox : !access.admin || access.mailbox)) return denied();
          if (sub === "workbench-ticket" && !browserOrigin) return denied();
          const input = await body();
          if (configure ? Object.keys(input).some(key => !["origin", "pathPrefix", "selector"].includes(key)) : Object.keys(input).length) {
            return json({error:"此操作的授权参数无效"},400);
          }
          const store = access.transaction ?? this.store;
          const current = async () => {
            const [signal, card, live] = await Promise.all([
              getPendingBusinessResourceSignal(store.db, spec.signalId),
              store.db.query<{status:string; project_id:string}>(
                "SELECT status,project_id FROM human_action_cards WHERE source_ref=? AND kind='browser_authorization'",
              ).get(id),
              store.db.query<{status:string; expires:string; config:string}>(
                "SELECT status,expires,config FROM browser_authorizations WHERE id=?",
              ).get(id),
            ]);
            return Boolean(await access.canProject(spec.projectId) &&
              signal && signal.project_id === spec.projectId && signal.names.includes(spec.name) &&
              (!access.inboxId || signal.foreman_inbox_id === access.inboxId) &&
              card && card.project_id === spec.projectId && ["open","claimed"].includes(card.status) &&
              live?.status === "pending" && live.config === row.config && live.expires > store.timestamp());
          };
          if (!await current()) return denied();
          if (configure) return json(await this.auth.configureVerification(id,input,store,access.afterCommit));
          if (sub === "open-verification") return json(await this.auth.openVerification(id,current));
          if (sub === "return") return json(this.auth.returnNative(id));
          if (sub === "workbench-ticket") {
            const selected = await this.auth.nativeTabScope(id);
            if (!selected.tabIds.length) await this.auth.openAuthorizationTab(id,current);
            const scope = {
              id, accountId: selected.accountId, expiresAt: row.expires.startsWith("9999-") ? Infinity : Date.parse(row.expires), current,
              progress: async () => {
                const verification = await this.auth.progress(id,true);
                const canConfirmLogin = await this.auth.canConfirmLogin(id);
                return { verification, canOpenVerification: Boolean(verification), canConfirmLogin };
              },
              tabs: async () => {
                const live = await this.auth.nativeTabScope(id);
                if (live.accountId !== selected.accountId) return [];
                const tabs = await this.chrome.tabs(live.accountId);
                return live.tabIds.flatMap(tabId => tabs.find(tab => tab.id === tabId) ?? []);
              },
            };
            const ticket = this.sockets.authorizationWorkbenchTicket(ticketOrigin, scope, async (path,payload,guard,owner) => {
              const target = /^\/accounts\/([^/]+)\/tabs\/([^/]+)\/(claim|release|input|dialog|file-upload|clipboard|permission|cdp|script)$/.exec(path);
              if (!target || !payload || typeof payload !== "object" || Array.isArray(payload)) return denied();
              const account = decodeURIComponent(target[1]);
              const tab = decodeURIComponent(target[2]);
              if (account !== scope.accountId) return denied();
              const {clientId,token,input,dialogId,accept,promptText} = payload as Record<string,unknown>;
              if (target[3] === "release") {
                if (typeof token !== "string") return denied();
                this.chrome.release(account,tab,token);
                return json({ok:true});
              }
              if (!guard || !await guard()) return denied();
              if (target[3] === "claim") {
                if (typeof clientId !== "string" || !/^[\w-]{8,80}$/.test(clientId)) return denied();
                const lease = await this.chrome.claim(account,tab,{kind:"human",id:clientId},true,owner);
                if (await guard()) return json(lease);
                this.chrome.release(account,tab,lease.token);
                return denied();
              }
              if (target[3] === "dialog") {
                if (typeof dialogId !== "string" || dialogId.length > 128 || typeof accept !== "boolean" ||
                  (promptText !== undefined && (typeof promptText !== "string" || promptText.length > 10000))) return denied();
                await this.chrome.respondToDialog(account,tab,dialogId,accept,promptText,guard);
                return json({ok:true});
              }
              if (typeof token !== "string") return denied();
              if (target[3] === "input") {
                await this.chrome.input(account,tab,token,input as BrowserInput,guard,owner);
                return json({ok:true});
              }
              const capabilityInput = input && typeof input === "object" && !Array.isArray(input)
                ? input as Record<string, unknown> : undefined;
              if (!capabilityInput) return denied();
              const capabilityOp = target[3] === "cdp" ? "browser.cdp.send" : target[3] === "script" ? "browser.script.evaluate"
                : target[3] === "clipboard" ? (capabilityInput.action === "paste" ? "browser.clipboard.write" : `browser.clipboard.${String(capabilityInput.action ?? "read")}`)
                  : target[3] === "permission" ? `browser.permission.${String(capabilityInput.operation ?? "get")}` : undefined;
              if (capabilityOp) return json(await performBrowserCapability(this.chrome,account,tab,token,capabilityOp,capabilityInput,{origins:[new URL(spec.entry).origin,...(spec.businessOrigin ? [spec.businessOrigin] : [])],allowBrowserScope:false}));
              const extended = this.chrome as unknown as {
                cdp?: (accountId:string, tabId:string, token:string, value:Record<string,unknown>) => Promise<unknown>;
                scriptEvaluate?: (accountId:string, tabId:string, token:string, value:Record<string,unknown>) => Promise<unknown>;
                fileStage?: (value:Record<string,unknown>) => Promise<unknown>;
                fileUpload?: (accountId:string, tabId:string, token:string, value:Record<string,unknown>) => Promise<unknown>;
                clipboard?: (accountId:string, tabId:string, token:string, value:Record<string,unknown>) => Promise<unknown>;
                permission?: (accountId:string, tabId:string, token:string, value:Record<string,unknown>) => Promise<unknown>;
              };
              if (target[3] === "file-upload" && typeof capabilityInput.phase === "string" && extended.fileStage) return json(await extended.fileStage(capabilityInput));
              const operation = target[3] === "cdp" ? extended.cdp : target[3] === "script" ? extended.scriptEvaluate
                : target[3] === "file-upload" ? extended.fileUpload : target[3] === "clipboard" ? extended.clipboard : extended.permission;
              if (!operation) return json({code:"BROWSER_CAPABILITY_UNAVAILABLE",error:"当前浏览器运行时尚未提供此能力"},501);
              return json(await operation(account,tab,token,capabilityInput));
            });
            return ticket ? json(ticket) : json({error:"工作台正在重新连接"},503);
          }
          return json(await this.auth.focusNative(id, undefined, current));
        }
        if ((sub === "presentation" || sub === "action") && !tabId && method === "POST") {
          if (sub === "action" ? (!access.admin || access.mailbox) : (!access.admin && !access.mailbox)) return denied();
          const store=access.transaction ?? this.store;
          const check=async()=>{
            const signal=await getPendingBusinessResourceSignal(store.db,spec.signalId);
            const card=await store.db.query<{status:string}>("SELECT status FROM human_action_cards WHERE source_ref=? AND kind='browser_authorization'").get(id);
            const live=await store.db.query<{status:string;expires:string}>("SELECT status,expires FROM browser_authorizations WHERE id=?").get(id);
            return !!signal && (!access.inboxId || signal.foreman_inbox_id === access.inboxId) &&
              !!card && ["open","claimed"].includes(card.status) && live?.status === "pending" && live.expires > store.timestamp();
          };
          if (!await check()) return denied();
          const location=await this.auth.location(id,access.transaction);
          const businessOrigin = webBusinessOrigin(spec);
          const target={account:spec.accountId,tab:location.tabId,origins:[new URL(spec.entry).origin,...(businessOrigin ? [businessOrigin] : [])]};
          const input=await body();
          if (sub==="presentation") return json(await this.auth.actions.present(id,target,input.actions,store,access.afterCommit));
          return json(await this.auth.actions.act(id,target,input,async()=>await check() && (await this.auth.location(id)).tabId===target.tab));
        }
        if (sub === "step" && method === "POST" && (access.admin || access.mailbox)) {
          const store = access.transaction ?? this.store;
          const signal = await getPendingBusinessResourceSignal(store.db,spec.signalId);
          if (!signal || access.inboxId && signal.foreman_inbox_id !== access.inboxId || row.status !== "pending" || row.expires <= this.store.timestamp()) return denied();
          const input = await body();
          const location = await this.auth.location(id,access.transaction);
          const businessOrigin = webBusinessOrigin(spec);
          const origins = [new URL(spec.entry).origin, ...(businessOrigin ? [businessOrigin] : [])];
          const privateTab = await this.chrome.observe(spec.accountId,location.tabId,undefined,{origins});
          const owner = await this.chrome.claim(spec.accountId,privateTab.id,{kind:"agent",id:"auth:"+id,origins});
          try {
            const operation = input.operation;
            let command: BrowserAction;
            if (operation === "snapshot") command = {type:"snapshot"};
            else if (operation === "click" && typeof input.selector === "string") command = {type:"click",selector:input.selector};
            else if (operation === "press" && input.key === "Enter") command={type:"press",key:"Enter"};
            else if (operation === "fill" && typeof input.selector === "string" && typeof input.text === "string") command={type:"fill",selector:input.selector,text:input.text};
            else if (operation === "fill_code" && spec.codeSelector && typeof input.resourceId === "string") {
              const source = await store.getSecretRequest(input.resourceId);
              if (!source || source.status !== "available" || source.projectId !== spec.projectId ||
                source.metadata.kind !== "one-time-code" || source.metadata.accountId !== spec.accountId || source.metadata.origin !== new URL(privateTab.url).origin) return denied();
              const code = await this.secret.get(source.vaultRef);
              if (!code) throw Error("本次登录码已失效");
              command={type:"fill",selector:spec.codeSelector,text:code};
            } else return json({error:"未知的授权操作"},400);
            const result=await this.chrome.perform(spec.accountId,privateTab.id,owner.token,command);
            return json({status:"pending", ...(operation === "snapshot" ? {elements:result.elements,cardReceipt:await this.auth.actions.receipt(id,store)} : {})});
          } finally { await this.chrome.release(spec.accountId,privateTab.id,owner.token); }
        }
        if (sub === "code" && method === "POST" && (access.admin || access.mailbox)) {
          const input = await body();
          if (typeof input.value !== "string") return json({error:"请输入本次验证码"},400);
          if (access.inboxId && (await getPendingBusinessResourceSignal(this.store.db,spec.signalId))?.foreman_inbox_id !== access.inboxId) return denied();
          await this.auth.enterCode(id,input.value);
          return json({accepted:true});
        }
        if (method === "GET" && !sub && access.admin) return json(await this.auth.location(id));
        return denied();
      }
      if (!access.admin || access.mailbox) return denied();
      if (op === "socket-ticket" && method === "POST") {
        await body();
        const issued=this.sockets.ticket(ticketOrigin,(path,payload) => this.handle(new Request(url.origin + "/api/v1/browser" + path, {
          method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload ?? {})
        }),access));
        // A draining keep-alive connection can outlive the listener which issued its tickets.
        return Response.json(issued ?? {error:"工作台正在重新连接"},{status:issued ? 200 : 503,
          headers:{"cache-control":"no-store","connection":"close"}});

      }
      if (op === "status" && method === "GET") return json(this.status());
      if (op === "settings" && method === "POST") {
        const {enabled,showWorkbench} = await body();
        if ((enabled === undefined && showWorkbench === undefined)
          || (enabled !== undefined && typeof enabled !== "boolean")
          || (showWorkbench !== undefined && typeof showWorkbench !== "boolean")) return json({error:"浏览器设置无效"},400);
        const patch = {
          ...(typeof enabled === "boolean" ? {enabled} : {}),
          ...(typeof showWorkbench === "boolean" ? {showWorkbench} : {}),
        };
        return json(await this.saveSettings(patch,url.origin));
      }
      if (op === "retry" && method === "POST") { await body(); this.chrome.retry(); return json(this.status()); }
      if (op === "workspace" && method === "GET") {
        if (!this.showWorkbench) return workbenchHidden();
        const projection = this.workbenchProjection.signal;
        const tabs = await this.chrome.workspaceTabs();
        return projection.aborted ? workbenchHidden() : json(tabs);
      }
      if (op === "accounts" && !id) {
        if (method === "GET") return json(await signedInBrowserAccounts(this.store,this.chrome));
        if (method === "POST") return json(await this.chrome.createAccount({name:String((await body()).name ?? "")}),201);
      }
      if (op === "accounts" && id && sub === "tabs") {
        if (method === "GET" && !tabId) return json(await this.chrome.tabs(id));
        if (method === "POST" && !tabId) {
          const payload = await body();
          if (id === "workspace-default" && !this.chrome.hasAccount(id)) this.chrome.createAccount({id, name:"默认浏览器"});
          return json(await this.chrome.openTab(id,String(payload.url ?? "about:blank")),201);
        }
        if (tabId && (action === "frame" || action === "stream") && method === "GET") {
          if (!this.showWorkbench) return workbenchHidden();
          const projection = this.workbenchProjection.signal;
          await this.chrome.openTab(id,undefined,tabId,true);
          if (projection.aborted) return workbenchHidden();
          const width = Number(url.searchParams.get("width")), height = Number(url.searchParams.get("height"));
          const requestedScale = Number(url.searchParams.get("scale")) || 1;
          const viewport = width > 0 && height > 0 && width <= 8192 && height <= 8192 && Number.isInteger(width) && Number.isInteger(height)
            ? { width, height, scale: Math.min(3, Math.max(1,requestedScale), Math.sqrt(16777216/(width*height))) } : undefined;
          if (action === "stream") {
            if (!viewport) return json({error:"需要有效的页面尺寸"},400);
            const stream = await this.chrome.screencast(id,tabId,viewport,AbortSignal.any([request.signal,projection])).catch(error => {
              if (!projection.aborted) throw error;
              return undefined;
            });
            if (!stream || projection.aborted) return workbenchHidden();
            return new Response(stream, {headers:{"content-type":"application/octet-stream","cache-control":"no-store, no-transform",
              "x-accel-buffering":"no","x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin"}});
          }
          const frame = await this.chrome.capture(id,tabId,viewport);
          if (projection.aborted) return workbenchHidden();
          return new Response(new Uint8Array(frame.bytes),{headers:{"content-type":"image/png","cache-control":"no-store",
            "x-viewport-width":String(frame.width),"x-viewport-height":String(frame.height),"cross-origin-resource-policy":"same-origin"}});
        }
        if (tabId && method === "POST") {
          const b = await body();
          if (action === "close") {
            if (typeof b.token !== "string") return denied();
            await this.chrome.closeTab(id,tabId,b.token);
            return json({closed:true});
          }
          if (action === "claim") {
            if (typeof b.clientId !== "string" || !/^[\w-]{8,80}$/.test(b.clientId)) return denied();
            return json(await this.chrome.claim(id,tabId,{kind:"human",id:b.clientId},b.takeover === true));
          }
          if (typeof b.token !== "string") return denied();
          if (action === "release") await this.chrome.release(id,tabId,b.token);
          else if (action === "input") await this.chrome.input(id,tabId,b.token,b.input as BrowserInput);
          else if (action === "navigate") await this.chrome.navigate(id,tabId,String(b.url ?? ""),b.token);
          else {
            const extended = this.chrome as unknown as {
              cdp?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
              scriptEvaluate?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
              target?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
              fileStage?: (input:Record<string,unknown>) => Promise<unknown>;
              fileUpload?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
              fileDownload?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
              clipboard?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
              permission?: (accountId:string, tabId:string, token:string, input:Record<string,unknown>) => Promise<unknown>;
            };
            const input = b as Record<string,unknown>;
            const capabilityOp = action === "cdp" ? "browser.cdp.send" : action === "script" ? "browser.script.evaluate"
              : action === "clipboard" ? (input.action === "paste" ? "browser.clipboard.write" : `browser.clipboard.${String(input.action ?? "read")}`)
                : action === "permission" ? `browser.permission.${String(input.operation ?? "get")}`
                  : action === "target" ? `browser.target.${String(input.operation ?? "list")}` : undefined;
            if (capabilityOp) return json(await performBrowserCapability(this.chrome, id, tabId, b.token, capabilityOp, input, { origins: ["*"], allowBrowserScope: true }));
            if (action === "file-upload" && typeof input.phase === "string" && extended.fileStage) {
              return json(await extended.fileStage(input));
            }
            const operation = action === "cdp" ? extended.cdp : action === "script" ? extended.scriptEvaluate
              : action === "target" ? extended.target : action === "clipboard" ? extended.clipboard
                : action === "permission" ? extended.permission : action === "file-download" ? extended.fileDownload : extended.fileUpload;
            if (!operation) return json({code:"BROWSER_CAPABILITY_UNAVAILABLE",error:"当前浏览器运行时尚未提供此能力"},501);
            if (action === "file-upload" && !input.fileHandle && typeof input.base64 === "string") {
              if (input.base64.length > 128 * 1024 * 1024) return json({error:"上传文件过大"},413);
              const staged = extended.fileStage ? await extended.fileStage({
                kind: "inline", name: input.name, mimeType: input.mimeType, base64: input.base64,
              }) : undefined;
              if (!staged) return json({code:"BROWSER_CAPABILITY_UNAVAILABLE",error:"当前浏览器运行时尚未提供文件暂存能力"},501);
              input.fileHandle = (staged as {id?:unknown}).id;
            }
            return json(await operation(id,tabId,b.token,input));
          }
          return json({ok:true});
        }
      }
      return json({error:"浏览器操作不存在"},404);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "BROWSER_ACCOUNT_INVALID") return json({error:"浏览器账号名称或标识无效",code},400);
      if (code === "BROWSER_NATIVE_DESKTOP_UNAVAILABLE" || code === "BROWSER_NATIVE_AUTHORIZATION_DEFERRED" ||
          code === "BROWSER_NATIVE_AUTHORIZATION_ACTIVE") return json({error:message,code},409);
      // Transport diagnostics can contain navigated URLs and short-lived OAuth parameters.
      return json({error: /^[\u3400-\u9fff\w ：，。·-]{1,128}$/u.test(message) ? message : "浏览器操作未完成，请检查账号、标签页和控制权"},409);
    }
  }
}
