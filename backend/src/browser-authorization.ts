import { createHash } from "node:crypto";
import { BrowserCardActions, browserCardSchema } from "./browser-card-actions";
import { randomUuid } from "./legacy/foundation";
import { isIP } from "node:net";
import { ownedProjectSecretRef } from "./project-secret-update";
import { insertIgnore } from "./sql";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import type { ManagedBrowser } from "./managed-browser";
import type { SecretProvider } from "./providers";
import type { BrowserAuthorizationStatus } from "./browser-authorization-status";
export type { BrowserAuthorizationStatus } from "./browser-authorization-status";

type Store = SqliteStore | AsyncBusinessStore;
type Match = { exactText?: boolean; origin: string; pathPrefix: string; selector: string; text: string };
type OAuth = { clientId: string; tokenUrl: string; authorizeUrl: string; scope: string; redirectUri: string };
export type LoginSpec = { projectId: string; signalId: string; name: string; accountId: string; mode: BrowserAuthorizationStatus["mode"];
  entry: string; match?: Match; oauth?: OAuth; codeSelector?: string };
type Ticket = { id: string; status: string; config: string; tab_id: string; expires: string; next_poll: number; poll_seconds: number; detail: string };
type PrivateLogin = { startUrl: string; state?: string; verifier?: string; deviceCode?: string; userCode?: string };
type TokenBundle = {access_token:string; refresh_token?:string; expiresAt?:number};
type Completed = (spec: LoginSpec, secretRequestId?: string) => Promise<void | "waiting" | "resumed" | "ended">;
const wrongAccount = "登录账号与申请不符";
export const browserAuthorizationSchema = `CREATE TABLE IF NOT EXISTS browser_authorizations (
  id VARCHAR(96) PRIMARY KEY, status VARCHAR(24) NOT NULL, config TEXT NOT NULL, tab_id VARCHAR(192) NOT NULL,
  expires VARCHAR(40) NOT NULL, next_poll BIGINT NOT NULL, poll_seconds INTEGER NOT NULL, detail VARCHAR(256) NOT NULL);
${browserCardSchema}`;
const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const nonce = () => digest(randomUuid() + randomUuid() + randomUuid());
const key = (id: string) => "vault://browser/auth/" + id;
const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
function field(v: unknown, max = 512): string {
  if (typeof v !== "string" || !v.trim() || v.length > max || /[\u0000-\u001f]/.test(v)) throw Error("授权参数无效");
  return v.trim();
}
function endpoint(input: unknown, localTest: boolean): URL {
  const url = new URL(field(input, 2048));
  const host = url.hostname.toLowerCase();
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host);
  if (url.username || url.password || url.hash || (url.protocol !== "https:" && !(localTest && local && url.protocol === "http:"))
    || (!localTest && (local || !host.includes(".") || isIP(host) || host.startsWith("[") || /\.(?:internal|local|localhost)$/.test(host)))) throw Error("需要官方 HTTPS 地址");
  return url;
}
export function loginSpec(input: unknown, redirectUri: string, localTest = false): LoginSpec {
  const b = object(input);
  const base = { projectId: field(b.projectId, 192), signalId: field(b.signalId, 192), accountId: field(b.accountId, 192), name: field(b.name, 96) };
  if (b.mode === "web") {
    const m = object(b.match);
    const pathPrefix = field(m.pathPrefix);
    if (!pathPrefix.startsWith("/") || pathPrefix.includes("?")) throw Error("登录目标路径无效");
    return { ...base, mode: "web", entry: endpoint(b.entry, localTest).href,
      match: { exactText:true, origin: endpoint(m.origin, localTest).origin, pathPrefix, selector: field(m.selector), text: field(m.text, 256) },
      ...(b.codeSelector ? { codeSelector: field(b.codeSelector) } : {}) };
  }
  if (b.mode !== "pkce" && b.mode !== "device") throw Error("未知授权类型");
  const oauth = { clientId: field(b.clientId), tokenUrl: endpoint(b.tokenUrl, localTest).href, authorizeUrl: endpoint(b.authorizeUrl, localTest).href,
    scope: b.scope ? field(b.scope) : "", redirectUri };
  return { ...base, mode: b.mode, entry: oauth.authorizeUrl, oauth };
}

// A public-client grant. Only the explicitly configured official endpoint receives the one-time code.
async function postForm(endpoint: string, fields: Record<string,string>, send: typeof fetch) {
  const response = await send(endpoint, { method: "POST", redirect: "error", headers: { Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields), signal: AbortSignal.timeout(12000) });
  const data = object(await response.json());
  if (!response.ok && !data.error) throw Error("授权服务暂时不可用");
  return data;
}
export class BrowserAuthorizations {
  readonly actions: BrowserCardActions;
  private timer?: ReturnType<typeof setTimeout>;
  private unsub?: () => void;
  private dirty = false;
  private retryMillis = 0;
  private failedWork = false;
  private work?: Promise<void>;
  private stopped = false;
  private readonly nativeAccounts = new Map<string, string>();
  constructor(private store: Store, private chrome: ManagedBrowser, private vault: SecretProvider, private complete: Completed,
    private options: { send?: typeof fetch; localTest?: boolean; changed?: () => void } = {}) {
    this.actions = new BrowserCardActions(store,chrome,()=>this.options.changed?.());
  }
  private async row(id: string) {
    return await this.store.db.query<Ticket>("SELECT * FROM browser_authorizations WHERE id=?").get(id);
  }
  async find(id: string) { return this.row(id); }
  startWatching() {
    if (this.stopped) return;
    this.unsub ??= this.chrome.subscribe?.(() => this.wake());
    this.wake();
  }
  private wake() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.dirty = true;
    if (this.work) return;
    this.work = Promise.resolve().then(async () => {
      while (this.dirty && !this.stopped) {
        this.dirty = false;
        this.failedWork = false;
        await this.tick();
      }
      await this.schedule();
    }).catch(() => this.alarm(2000)).finally(() => {
      this.work = undefined;
      if (this.dirty && !this.stopped) this.wake();
    });
  }
  private alarm(delay: number) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => this.wake(), Math.max(10, Math.min(delay, 2147483647)));
    (this.timer as unknown as {unref?:()=>void})?.unref?.();
  }
  private async schedule() {
    const rows = await this.store.db.query<Ticket>("SELECT status,expires,next_poll,config FROM browser_authorizations WHERE status IN ('created','opening','pending','exchanging','verified') OR (status='applied' AND next_poll>0)").all();
    const now = this.store.clock.now().getTime();
    this.retryMillis = this.failedWork ? Math.min(60000, Math.max(1000, this.retryMillis * 2)) : 0;
    let delay = this.retryMillis || Infinity;
    for (const row of rows) {
      if (row.status !== "applied") delay = Math.min(delay, Date.parse(row.expires) - now);
      const mode = (JSON.parse(row.config) as LoginSpec).mode;
      if (row.status === "applied" || row.status === "exchanging" || (this.chrome.status().state === "ready" &&
          (row.status === "opening" || row.status === "pending" && mode === "device"))) {
        delay = Math.min(delay, Number(row.next_poll) - now);
      }
    }
    if (Number.isFinite(delay)) this.alarm(Math.max(this.retryMillis, delay));
  }
  private transitioned() { this.options.changed?.(); this.wake(); }
  async close() {
    this.stopped = true;
    this.unsub?.();
    clearTimeout(this.timer);
    await this.work;
    for (const id of this.nativeAccounts.keys()) this.releaseNative(id);
  }
  async start(spec: LoginSpec, store: Store = this.store, afterCommit?: (wake: () => void) => void) {
    const id = "login-" + digest(JSON.stringify([spec.signalId, spec.name, spec.accountId]));
    const db = store.db;
    await db.query(insertIgnore(db.dialect ?? "sqlite", "browser_authorizations",
      ["id","status","config","tab_id","expires","next_poll","poll_seconds","detail"], ["id"], Array(8).fill("?")))
      .run(id, "created", JSON.stringify(spec), "", new Date(this.store.clock.now().getTime()+15*60_000).toISOString(), 0, 5, "");
    const existing = await db.query<Ticket>("SELECT * FROM browser_authorizations WHERE id=?").get(id);
    if (existing?.status === "failed") {
      await db.query("UPDATE browser_authorizations SET status='created',config=?,tab_id='',next_poll=0,expires=?,detail='' WHERE id=? AND status='failed'")
        .run(JSON.stringify(spec),new Date(this.store.clock.now().getTime()+900000).toISOString(),id);
      await db.query("UPDATE human_action_cards SET status='open',expires_at=?,updated_at=?,claim_token=NULL,claimed_by=NULL WHERE source_ref=? AND kind='browser_authorization' AND status IN ('cancelled','rejected','expired')")
        .run(new Date(this.store.clock.now().getTime()+900000).toISOString(),this.store.timestamp(),id);
      // A retry must navigate a new tab so an old challenge cannot satisfy the new request.
      if (existing.tab_id && this.chrome.status().enabled) await this.chrome.closeTab(spec.accountId,existing.tab_id).catch(()=>{});
      existing.status="created"; existing.config=JSON.stringify(spec);
    }
    if (!existing || existing.config !== JSON.stringify(spec)) throw Error("当前申请已绑定其他授权参数");
    const project = await store.getProject(spec.projectId);
    const card = await store.createHumanActionCard({ kind: "browser_authorization", title: "浏览器授权", summary: spec.name,
      sourceRef: id, projectId: spec.projectId, businessSystemId: project?.businessSystemId, idempotencyKey: "browser-auth:" + id,
      expiresAt: existing.expires, payload: { authorizationId: id, accountId: spec.accountId, name: spec.name }, answerSchema: {} });
    if (afterCommit) afterCommit(() => this.startWatching());
    else this.startWatching();
    return { id, cardId: card.id, status: existing.status };
  }
  private async linkedTabs(accountId: string, tabId: string) {
    this.chrome.prepareNativeAuthorization?.(accountId);
    const tabs = await this.chrome.tabs(accountId);
    const related = new Set([tabId]);
    for (let pass=0; pass<tabs.length; pass++) {
      const before = related.size;
      for (const tab of tabs) if (tab.openerId && related.has(tab.openerId)) related.add(tab.id);
      if (related.size === before) break;
    }
    return tabs.filter(tab=>related.has(tab.id));
  }
  private async privateData(id: string): Promise<PrivateLogin | undefined> {
    const value = await this.vault.get(key(id));
    return value ? JSON.parse(value) as PrivateLogin : undefined;
  }
  private async prepare(row: Ticket, spec: LoginSpec) {
    let data = await this.privateData(row.id);
    let interval = Number(row.poll_seconds);
    let expires = row.expires;
    if (!data) {
      data = { startUrl: spec.entry };
      const oauth = spec.oauth;
      if (oauth && spec.mode === "pkce") {
        const url = new URL(oauth.authorizeUrl);
        const state = row.id + "." + nonce();
        const verifier = nonce();
        for (const [k,v] of Object.entries({ response_type: "code", client_id: oauth.clientId, redirect_uri: oauth.redirectUri,
          scope: oauth.scope, state, code_challenge: digest(verifier), code_challenge_method: "S256" })) url.searchParams.set(k,v);
        data = { startUrl: url.href, state, verifier };
      } else if (oauth && spec.mode === "device") {
        const result = await postForm(oauth.authorizeUrl, { client_id: oauth.clientId, scope: oauth.scope }, this.options.send ?? fetch);
        data = { startUrl: endpoint(result.verification_uri_complete ?? result.verification_uri, !!this.options.localTest).href,
          userCode: field(result.user_code), deviceCode: field(result.device_code, 4096) };
        interval = Math.max(1, Math.min(300, Number(result.interval) || 5));
        expires = new Date(Math.min(Date.parse(expires), this.store.clock.now().getTime() + Math.max(1,Number(result.expires_in) || 900)*1000)).toISOString();
      }
      await this.vault.put(key(row.id), JSON.stringify(data));
    }
    this.chrome.prepareNativeAuthorization?.(spec.accountId);
    const tab = await this.chrome.openTab(spec.accountId, data.startUrl, row.id);
    await this.chrome.watchAuthorizationDialog?.(spec.accountId, tab.id);
    await this.store.db.query("UPDATE browser_authorizations SET status='pending',tab_id=?,next_poll=?,poll_seconds=?,expires=? WHERE id=? AND status='opening'")
      .run(tab.id, this.store.clock.now().getTime()+interval*1000,interval,expires,row.id);
    this.transitioned();
  }
  async location(id: string, store: Store = this.store) {
    const row = await store.db.query<Ticket>("SELECT * FROM browser_authorizations WHERE id=?").get(id);
    if (!row) throw Error("授权事项不存在");
    const spec = JSON.parse(row.config) as LoginSpec;
    const secret = row.status === "pending" && spec.mode === "device" ? await this.privateData(id) : undefined;
    const tabs = row.tab_id && row.status === "pending" && this.chrome.status().state === "ready"
      ? await this.linkedTabs(spec.accountId,row.tab_id) : [];
    return { id, accountId: spec.accountId, tabId: tabs.at(-1)?.id ?? row.tab_id, status: row.status, detail: row.detail,
      userCode: secret?.userCode, canEnterCode: !!spec.codeSelector && row.status === "pending" };
  }
  async cardStatus(id: string, canProject: (id: string) => boolean | Promise<boolean>, showDeviceCode: boolean): Promise<BrowserAuthorizationStatus | undefined> {
    const row = await this.find(id);
    if (!row) return;
    const spec = JSON.parse(row.config) as LoginSpec;
    const card = await this.store.db.query<{ status: string; project_id: string }>(`SELECT status,project_id FROM human_action_cards
      WHERE source_ref=? AND kind='browser_authorization'`).get(id);
    if (!card || card.project_id !== spec.projectId || !await canProject(spec.projectId)) return;

    let stage: BrowserAuthorizationStatus["stage"];
    const chrome = this.chrome.status();
    if (card.status === "cancelled") stage = "cancelled";
    else if (row.status === "applied") stage = "applied";
    else if (card.status === "expired" || row.expires <= this.store.timestamp()) stage = "expired";
    else if (row.status === "failed" || card.status === "rejected" || chrome.state === "failed") stage = "failed";
    else if (row.status === "verified" || row.status === "exchanging") stage = "verifying";
    else if (!chrome.enabled) stage = "disabled";
    else if (row.status !== "pending") stage = "preparing";
    else stage = row.detail === wrongAccount ? "wrong_account" : "waiting";

    const device = spec.mode === "device" && stage === "waiting" ? await this.privateData(id) : undefined;
    const userCode = device?.userCode;
    const pending = stage === "waiting" || stage === "wrong_account";
    const tabs = pending && row.tab_id ? await this.liveLinkedTabs(spec.accountId,row.tab_id) : [];
    const current = tabs.at(-1);
    const origin = new URL(current?.url?.startsWith("https://") || current?.url?.startsWith("http://") ? current.url : device?.startUrl ?? spec.entry).origin;
    const dialog = current ? await this.chrome.watchAuthorizationDialog?.(spec.accountId, current.id).catch(() => undefined) : undefined;
    const buttons = showDeviceCode && pending && current && !dialog ? await this.actions.publicState(id,current.id) : {};
    const canFocus = Boolean(showDeviceCode && pending && current &&
      await this.chrome.canFocusAuthorization?.(spec.accountId, current.id));
    const canReopen = Boolean(showDeviceCode && pending && !current && row.tab_id
      && await this.chrome.canReopenAuthorization?.(spec.accountId) && await this.privateData(id));
    const nativeFocused = Boolean(showDeviceCode && pending && this.chrome.hasNativeHandoff?.(spec.accountId, id));
    return { stage, mode: spec.mode, origin, ...buttons,
      ...(showDeviceCode && pending && { canFocus, nativeFocused, popup: Boolean(current?.openerId) }),
      ...(canReopen && { canReopen }),
      ...(showDeviceCode && dialog && { dialog }),
      ...(showDeviceCode && userCode && /^[A-Z0-9 -]{4,32}$/i.test(userCode) && { userCode }) };
  }
  private async liveLinkedTabs(accountId: string, tabId: string) {
    const tabs = await this.linkedTabs(accountId, tabId);
    if (!this.chrome.hasLiveAuthorizationTab) return tabs;
    const live = await Promise.all(tabs.map(tab => this.chrome.hasLiveAuthorizationTab(accountId,tab.id)));
    return tabs.filter((_, index) => live[index]);
  }
  async nativeTabScope(id: string): Promise<{ accountId: string; tabIds: string[] }> {
    const row = await this.row(id);
    const card = await this.store.db.query<{status: string}>(
      "SELECT status FROM human_action_cards WHERE source_ref=? AND kind='browser_authorization'",
    ).get(id);
    if (!row?.tab_id || row.status !== "pending" || row.expires <= this.store.timestamp()
      || !card || !["open", "claimed"].includes(card.status)) throw Error("此授权事项当前无法打开浏览器");
    const spec = JSON.parse(row.config) as LoginSpec;
    const related = await this.liveLinkedTabs(spec.accountId, row.tab_id);
    return { accountId: spec.accountId, tabIds: related.map(tab => tab.id) };
  }
  async focusNative(id: string, tabId?: string, current = async () => true): Promise<{ focused: true }> {
    const {accountId, tabIds} = await this.nativeTabScope(id);
    let preferred = tabId ? tabIds.find(related => related === tabId) : tabIds.at(-1);
    if (!preferred && !tabId && !tabIds.length) {
      const entry = await this.privateData(id);
      if (!entry || !await this.chrome.canReopenAuthorization(accountId)) throw Error("当前环境无法重新打开 Chrome 授权页面");
      const row = await this.row(id);
      if (!row?.tab_id || row.status !== "pending" || !await current()) throw Error("此授权事项当前无法打开浏览器");
      await this.actions.invalidate(id);
      if (!await current()) throw Error("此授权事项当前无法打开浏览器");
      const reopened = await this.chrome.openTab(accountId, entry.startUrl, row.tab_id);
      await this.chrome.watchAuthorizationDialog?.(accountId,reopened.id);
      preferred = reopened.id;
    }
    if (!preferred) throw Error("找不到此授权关联的浏览器标签页");
    if (!await current()) throw Error("此授权事项当前无法打开浏览器");
    try {
      await this.chrome.focusAuthorization(accountId, preferred, id);
    } catch (error) {
      const fallback = (await this.nativeTabScope(id)).tabIds.at(-1);
      if (!fallback || fallback === preferred || (error as {code?: string}).code !== "BROWSER_TAB_MISSING") throw error;
      await this.chrome.focusAuthorization(accountId, fallback, id);
    }
    this.nativeAccounts.set(id, accountId);
    if ((await this.row(id))?.status !== "pending") this.releaseNative(id);
    this.transitioned();
    return { focused: true };
  }
  returnNative(id: string): { returned: true } {
    this.releaseNative(id);
    this.transitioned();
    return { returned: true };
  }
  private releaseNative(id: string) {
    const accountId = this.nativeAccounts.get(id);
    if (!accountId) return;
    this.chrome.returnAuthorization(accountId, id);
    this.nativeAccounts.delete(id);
  }
  async enterCode(id: string, value: string) {
    const row = await this.find(id);
    if (!row || row.status !== "pending" || row.expires <= this.store.timestamp()) throw Error("授权事项当前不能输入验证码");
    const spec = JSON.parse(row.config) as LoginSpec;
    if (!spec.codeSelector) throw Error("此站点未登记验证码输入框");
    const target = (await this.location(id)).tabId;
    const lease = await this.chrome.claim(spec.accountId,target,{ kind:"agent",id:"auth:"+id,origins:[new URL(spec.entry).origin] });
    try {
      await this.chrome.perform(spec.accountId,target,lease.token,{ type:"fill",selector:spec.codeSelector,text:field(value,128) });
      await this.chrome.perform(spec.accountId,target,lease.token,{ type:"press",selector:spec.codeSelector,key:"Enter" });
    } finally { await this.chrome.release(spec.accountId,target,lease.token); }
  }
  private async fail(id: string, message: string, cancelled = false) {
    const changed = await this.store.db.query("UPDATE browser_authorizations SET status='failed',detail=? WHERE id=? AND status<>\x27applied\x27 AND (status<>\x27verified\x27 OR ?=1)").run(message,id,cancelled ? 1 : 0);
    if (!changed.changes) return;
    this.releaseNative(id);
    this.transitioned();
    await this.store.db.query("UPDATE human_action_cards SET status='rejected',updated_at=? WHERE source_ref=? AND kind='browser_authorization' AND status IN ('open','claimed')").run(this.store.timestamp(),id);
    await this.vault.delete(key(id));
  }
  async callback(url: URL) {
    const state = url.searchParams.get("state") ?? "";
    const id = state.split(".")[0];
    const row = await this.row(id);
    if (!row || row.status !== "pending" || row.expires <= this.store.timestamp()) return false;
    const data = await this.privateData(id);
    const spec = JSON.parse(row.config) as LoginSpec;
    if (!spec.oauth || spec.mode !== "pkce" || !data?.verifier || state !== data.state) return false;
    if (url.searchParams.has("error")) { await this.fail(id,"服务商未批准授权"); return false; }
    const card = await this.store.db.query<{status:string}>("SELECT status FROM human_action_cards WHERE source_ref=? AND kind=\x27browser_authorization\x27").get(id);
    if (!card || !["open","claimed"].includes(card.status)) return false;
    const code = url.searchParams.get("code");
    if (!code || code.length > 4096) return false;
    const acquired = await this.store.db.query("UPDATE browser_authorizations SET status='exchanging',next_poll=? WHERE id=? AND status='pending'").run(this.store.clock.now().getTime()+20000,id);
    if (!acquired.changes) return false;
    try {
      const result = await postForm(spec.oauth.tokenUrl, { grant_type:"authorization_code", client_id:spec.oauth.clientId,
        redirect_uri:spec.oauth.redirectUri,code,code_verifier:data.verifier },this.options.send ?? fetch);
      await this.saveToken(id,result);
      return true;
    } catch { await this.fail(id,"授权码交换未成功，请重新授权"); return false; }
  }
  private async saveToken(id: string, result: Record<string,unknown>) {
    const token = field(result.access_token, 16384);
    await this.vault.put("vault://browser/token/" + id,JSON.stringify({ access_token:token,
      ...(typeof result.refresh_token === "string" && {refresh_token:result.refresh_token}),
      ...(Number(result.expires_in)>0 && {expiresAt:this.store.clock.now().getTime()+Number(result.expires_in)*1000}) }));
    await this.store.db.query("UPDATE browser_authorizations SET status='verified' WHERE id=? AND status IN ('exchanging','pending')").run(id);
    this.transitioned();
  }
  private async finish(row: Ticket, spec: LoginSpec) {
    let secretId: string | undefined;
    let renewAt = 0;
    const db = this.store.db;
    if (spec.oauth) {
      const bundle = await this.vault.get("vault://browser/token/" + row.id);
      if (!bundle) throw Error("凭据暂不可用");
      secretId = "oauth-" + row.id;
      const hex = createHash("sha256").update(secretId).digest("hex").slice(0,32);
      const ref = "vault://secret/" + [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
      const value = JSON.parse(bundle) as TokenBundle;
      if (!await this.store.getSecretRequest(secretId)) await this.vault.put(ref, value.access_token);
      renewAt = value.expiresAt ?? 0;
      const at = this.store.timestamp();
      await db.query(insertIgnore(db.dialect ?? "sqlite", "secret_requests", ["id","project_id","name","vault_ref","status","metadata","created_at","updated_at"],["id"],Array(8).fill("?")))
        .run(secretId,spec.projectId,spec.name,ref,"available",JSON.stringify({purpose:"OAuth",accountId:spec.accountId}),at,at);
    }
    const disposition = await this.complete(spec,secretId);
    if (disposition === "ended") { await this.fail(row.id,"原任务已结束或已经使用其他资源",true); return; }
    const detail = disposition === "waiting" ? "已授权，等待其余资源" : "已授权，原任务已恢复";
    await db.query("UPDATE human_action_cards SET status='applied',answer=?,answered_by='browser',updated_at=? WHERE source_ref=? AND kind='browser_authorization' AND status IN ('open','claimed')")
      .run(JSON.stringify({state:"available"}),this.store.timestamp(),row.id);
    const done = await db.query("UPDATE browser_authorizations SET status='applied',next_poll=?,detail=? WHERE id=? AND status='verified'").run(renewAt,detail,row.id);
    if (done.changes) {
      this.releaseNative(row.id);
      await this.store.appendEvent("human-action.updated",{kind:"browser_authorization",status:"applied",projectId:spec.projectId});
      this.transitioned();
    }
    await this.vault.delete(key(row.id));
  }
  private async renew(row: Ticket, spec: LoginSpec) {
    if (!spec.oauth) return;
    const db = this.store.db;
    const claimed = await db.query("UPDATE browser_authorizations SET next_poll=? WHERE id=? AND status='applied' AND next_poll=?")
      .run(this.store.clock.now().getTime()+30000,row.id,row.next_poll);
    if (!claimed.changes) return;
    const secret = await this.store.getSecretRequest("oauth-" + row.id);
    const bundleRef = "vault://browser/token/" + row.id;
    if (!secret || secret.status !== "available") {
      await db.query("UPDATE browser_authorizations SET next_poll=0 WHERE id=?").run(row.id);
      await this.vault.delete(bundleRef);
      return;
    }
    const prior = JSON.parse(await this.vault.get(bundleRef) ?? "{}") as TokenBundle;
    // An explicitly rotated project credential takes priority over the old OAuth session.
    if (await this.vault.get(secret.vaultRef) !== prior.access_token) {
      await db.query("UPDATE browser_authorizations SET next_poll=0 WHERE id=?").run(row.id);
      await this.vault.delete(bundleRef);
      return;
    }
    const result = prior.refresh_token ? await postForm(spec.oauth.tokenUrl,{
      grant_type:"refresh_token",client_id:spec.oauth.clientId,refresh_token:prior.refresh_token
    },this.options.send ?? fetch) : {};
    if (typeof result.access_token !== "string") {
      if (!prior.refresh_token || result.error === "invalid_grant" || result.error === "invalid_client") {
        await this.store.setSecretStatus(secret.id,"expired");
        await db.query("UPDATE browser_authorizations SET next_poll=0,detail=? WHERE id=?").run("服务商凭证已过期，需要重新授权",row.id);
        await this.vault.delete(bundleRef);
      }
      return;
    }
    const staged = "vault://secret/" + this.store.uuid();
    const token = field(result.access_token,16384);
    await this.vault.put(staged,token);
    if (!await this.store.replaceAvailableSecret(secret,staged)) {
      await this.vault.delete(staged);
      return;
    }
    const next = Number(result.expires_in)>0 ? this.store.clock.now().getTime()+Number(result.expires_in)*1000 : 0;
    await this.vault.put(bundleRef,JSON.stringify({access_token:token,refresh_token:result.refresh_token ?? prior.refresh_token,expiresAt:next}));
    await db.query("UPDATE browser_authorizations SET next_poll=? WHERE id=?").run(next,row.id);
    if (ownedProjectSecretRef(secret.vaultRef) && !await this.store.hasProjectSecretReference(secret.vaultRef)) await this.vault.delete(secret.vaultRef);
  }
  async tick() {
    const db = this.store.db;
    const rows = await db.query<Ticket>("SELECT * FROM browser_authorizations WHERE status IN ('created','opening','pending','exchanging','verified') OR (status='applied' AND next_poll>0 AND next_poll<=?) ORDER BY expires").all(this.store.clock.now().getTime());
    for (const row of rows) {
      if (this.stopped) return;
      try {
        const spec = JSON.parse(row.config) as LoginSpec;
        if (row.status === "applied") { await this.renew(row,spec); continue; }
        const card = await db.query<{status:string}>("SELECT status FROM human_action_cards WHERE source_ref=? AND kind='browser_authorization'").get(row.id);
        if (!card) continue;
        if (["cancelled","expired","rejected"].includes(card.status)) { await this.fail(row.id,"事项已结束",true); continue; }
        if (row.status === "verified") { await this.finish(row,spec); continue; }
        if (Date.parse(row.expires) <= this.store.clock.now().getTime()) { await this.fail(row.id,"授权已过期"); continue; }
        if (row.status === "exchanging") {
          if (Number(row.next_poll) <= this.store.clock.now().getTime()) {
            if (await this.vault.has("vault://browser/token/" + row.id)) await db.query("UPDATE browser_authorizations SET status='verified' WHERE id=? AND status='exchanging'").run(row.id);
            else await this.fail(row.id,"授权交换中断，请重新授权");
          }
          continue;
        }
        if (this.chrome.status().state !== "ready") continue;
        if (row.status === "created" || row.status === "opening") {
          const claimed = await db.query("UPDATE browser_authorizations SET status='opening',next_poll=? WHERE id=? AND (status='created' OR (status='opening' AND next_poll<=?))").run(this.store.clock.now().getTime()+30000,row.id,this.store.clock.now().getTime());
          if (claimed.changes) await this.prepare(row,spec);
          continue;
        }
        if (spec.mode !== "web" && row.tab_id) {
          const initiation = await this.privateData(row.id);
          if (initiation) await this.chrome.openTab(spec.accountId,initiation.startUrl,row.tab_id,true);
        }
        if (spec.mode === "web" && spec.match) {
          const tabs = await this.linkedTabs(spec.accountId,row.tab_id);
          let mismatched = false;
          let verified = false;
          for (const tab of tabs.reverse()) {
            await this.chrome.openTab(spec.accountId,undefined,tab.id,true);
            if (await this.chrome.watchAuthorizationDialog?.(spec.accountId,tab.id)) continue;
            await this.chrome.watchLogin?.(spec.accountId,tab.id,spec.match);
            if ((await this.chrome.observe(spec.accountId,tab.id,spec.match)).matches) {
              await db.query("UPDATE browser_authorizations SET status='verified',tab_id=? WHERE id=? AND status='pending'").run(tab.id,row.id);
              verified = true;
              this.transitioned();
              break;
            }
            if (!mismatched) {
              const { origin, pathPrefix, selector } = spec.match;
              mismatched = (await this.chrome.observe(spec.accountId,tab.id,{origin,pathPrefix,selector})).matches === true;
            }
          }
          if (!verified && row.detail !== (mismatched ? wrongAccount : "")) {
            const updated = await db.query("UPDATE browser_authorizations SET detail=? WHERE id=? AND status='pending' AND detail=?")
              .run(mismatched ? wrongAccount : "", row.id, row.detail);
            if (updated.changes) this.transitioned();
          }
        } else if (spec.mode === "device" && spec.oauth && Number(row.next_poll)<=this.store.clock.now().getTime()) {
          const locked = await db.query("UPDATE browser_authorizations SET next_poll=? WHERE id=? AND status='pending' AND next_poll=?")
            .run(this.store.clock.now().getTime()+Math.max(15,Number(row.poll_seconds))*1000,row.id,row.next_poll);
          if (!locked.changes) continue;
          const data = await this.privateData(row.id);
          if (!data?.deviceCode) continue;
          const result = await postForm(spec.oauth.tokenUrl,{grant_type:"urn:ietf:params:oauth:grant-type:device_code",client_id:spec.oauth.clientId,device_code:data.deviceCode},this.options.send ?? fetch);
          if (result.access_token) await this.saveToken(row.id,result);
          else if (result.error === "slow_down" || result.error === "authorization_pending") {
            const seconds = Number(row.poll_seconds)+(result.error === "slow_down" ? 5 : 0);
            await db.query("UPDATE browser_authorizations SET poll_seconds=?,next_poll=? WHERE id=? AND status='pending'").run(seconds,this.store.clock.now().getTime()+seconds*1000,row.id);
          } else await this.fail(row.id,"设备授权已拒绝或过期");
        }
      } catch { this.failedWork = true; }
    }
  }
}
