import { createHash } from "node:crypto";
import { BrowserCardActions, browserCardSchema } from "./browser-card-actions";
import { browserHealthSchema, healthScopeSql, sessionMarker, type HealthRuleRow } from "./browser-session-health";
import { randomUuid } from "./legacy/foundation";
import { isIP } from "node:net";
import { ownedProjectSecretRef } from "./project-secret-update";
import { getPendingBusinessResourceSignal } from "./business-resource-grants";
import { insertIgnore } from "./sql";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import type { ManagedBrowser } from "./managed-browser";
import type { SecretProvider } from "./providers";
import type { BrowserAuthorizationStatus, WebVerificationProgress } from "./browser-authorization-status";
import { adminLoginConfirmation, broadLoginMarker, relatedAuthorizationTabs, verificationPage, webBusinessOrigin, webVerificationMatch, type WebLoginMatch } from "./browser-verification";
export type { BrowserAuthorizationStatus, WebVerificationProgress } from "./browser-authorization-status";

type Store = SqliteStore | AsyncBusinessStore;
type OAuth = { clientId: string; tokenUrl: string; authorizeUrl: string; scope: string; redirectUri: string };
export type LoginSpec = { projectId: string; signalId: string; name: string; accountId: string; mode: BrowserAuthorizationStatus["mode"];
  entry: string; match?: WebLoginMatch; businessOrigin?: string; oauth?: OAuth; codeSelector?: string };
type Ticket = { id: string; status: string; config: string; tab_id: string; expires: string; next_poll: number; poll_seconds: number; detail: string };
type PrivateLogin = { startUrl: string; state?: string; verifier?: string; deviceCode?: string; userCode?: string };
type TokenBundle = {access_token:string; refresh_token?:string; expiresAt?:number};
type Completed = (spec: LoginSpec, secretRequestId?: string) => Promise<void | "waiting" | "resumed" | "paused" | "ended">;
const authorizationExpired = "授权已过期";
const cardEnded = "事项已结束";
const authorizationCancelled = "授权已取消";
const activeCard = `EXISTS (SELECT 1 FROM human_action_cards WHERE source_ref=browser_authorizations.id
  AND kind='browser_authorization' AND idempotency_key=? AND status IN ('open','claimed'))`;
const cardKey = (id: string) => `browser-auth:${id}`;
// Browser tickets use a non-null ISO deadline so existing clients can compare it by timestamp.
export const webDeadline = "9999-12-31T23:59:59.999Z";
const providerDeadline = 15 * 60_000;
export const browserAuthorizationSchema = `CREATE TABLE IF NOT EXISTS browser_authorizations (
  id VARCHAR(96) PRIMARY KEY, status VARCHAR(24) NOT NULL, config TEXT NOT NULL, tab_id VARCHAR(192) NOT NULL,
  expires VARCHAR(40) NOT NULL, next_poll BIGINT NOT NULL, poll_seconds INTEGER NOT NULL, detail VARCHAR(256) NOT NULL);
${browserCardSchema}
${browserHealthSchema}`;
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
function loginMatch(input: unknown, localTest: boolean): WebLoginMatch {
  const match = object(input);
  const origin = endpoint(match.origin, localTest).origin;
  const pathPrefix = field(match.pathPrefix);
  if (!pathPrefix.startsWith("/") || pathPrefix.startsWith("//") || /[?#\\]/.test(pathPrefix)
    || new URL(origin + pathPrefix).pathname !== pathPrefix) throw Error("登录目标路径无效");
  const selector = field(match.selector);
  if (broadLoginMarker.test(selector)) throw Error("需要登录后的页面标识");
  return { origin, pathPrefix, selector };
}
function storedSpec(config: string): LoginSpec {
  const spec = JSON.parse(config) as LoginSpec;
  if (spec.match) {
    const { origin, pathPrefix, selector } = spec.match;
    spec.match = { origin, pathPrefix, selector };
  }
  return spec;
}
function verificationProgress(row: Ticket, spec: LoginSpec, includeAdminPath: boolean): WebVerificationProgress | undefined {
  if (spec.mode !== "web" || !spec.match || !["created", "opening", "pending", "verified", "finishing"].includes(row.status)) return;
  const code = ["verified", "finishing"].includes(row.status) ? "verifying" : row.detail === "account_marker_missing" ? row.detail : "no_verification_page";
  const { origin, pathPrefix } = spec.match;
  return { code, ...(includeAdminPath && { verificationOriginPath: origin + new URL(origin + pathPrefix).pathname }) };
}
export function loginSpec(input: unknown, redirectUri: string, localTest = false): LoginSpec {
  const b = object(input);
  const base = { projectId: field(b.projectId, 192), signalId: field(b.signalId, 192), accountId: field(b.accountId, 192), name: field(b.name, 96) };
  if (b.mode === "web") {
    const match = b.match === undefined ? undefined : loginMatch(b.match,localTest);
    const businessOrigin = b.businessOrigin === undefined ? undefined : endpoint(b.businessOrigin,localTest).origin;
    if (businessOrigin && match && match.origin !== businessOrigin) throw Error("验证页面需要使用已登记的业务站点");
    return { ...base, mode: "web", entry: endpoint(b.entry, localTest).href,
      ...(match && { match }), ...(businessOrigin && { businessOrigin }),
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
  private nextHealthCheck = 0;
  private healthCursor = "";
  private failedWork = false;
  private work?: Promise<void>;
  private stopped = false;
  private reconciledWebCards = false;
  private readonly nativeAccounts = new Map<string, string>();
  private readonly tabWork = new Map<string, Promise<unknown>>();
  private readonly settling = new Set<string>();
  private readonly verificationTabs = new Map<string, string>();
  private readonly loginWatches = new Map<string, AbortController>();
  constructor(private store: Store, private chrome: ManagedBrowser, private vault: SecretProvider, private complete: Completed,
    private options: { send?: typeof fetch; localTest?: boolean; changed?: () => void; beforeResume?:(id:string)=>void } = {}) {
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
    const rows = await this.store.db.query<Ticket>(`SELECT status,expires,next_poll,config FROM browser_authorizations
      WHERE status IN ('created','opening','pending','exchanging','verified','finishing')
      OR (status IN ('applied','cancelled') AND next_poll>0)`).all();
    const now = this.store.clock.now().getTime();
    this.retryMillis = this.failedWork ? Math.min(60000, Math.max(1000, this.retryMillis * 2)) : 0;
    let delay = this.retryMillis || Infinity;
    for (const row of rows) {
      const mode = (JSON.parse(row.config) as LoginSpec).mode;
      if (!["applied","cancelled","finishing"].includes(row.status) && row.expires !== webDeadline) delay = Math.min(delay, Date.parse(row.expires) - now);
      if (["applied","cancelled","exchanging","finishing"].includes(row.status) || (this.chrome.status().state === "ready" &&
          (row.status === "opening" || row.status === "pending" && mode === "device"))) {
        delay = Math.min(delay, Number(row.next_poll) - now);
      }
    }
    if (typeof this.chrome.sessionHealth === "function" && this.chrome.status().state === "ready") delay = Math.min(delay, this.nextHealthCheck - now);
    if (Number.isFinite(delay)) this.alarm(Math.max(this.retryMillis, delay));
  }
  private transitioned() { this.options.changed?.(); this.wake(); }
  async close() {
    this.stopped = true;
    this.unsub?.();
    clearTimeout(this.timer);
    await this.work;
    for (const id of this.loginWatches.keys()) this.stopLoginWatch(id);
    for (const id of this.nativeAccounts.keys()) this.releaseNative(id);
  }
  private stopLoginWatch(id: string) {
    this.loginWatches.get(id)?.abort();
    this.loginWatches.delete(id);
  }
  async start(spec: LoginSpec, store: Store = this.store, afterCommit?: (wake: () => void) => void, ordinary = false) {
    // Single-resource Operator requests share their signal's identity with the card and cancellation fence.
    const id = ordinary ? spec.signalId : "login-" + digest(JSON.stringify([spec.signalId, spec.name, spec.accountId]));
    const db = store.db;
    const expires = spec.mode === "web" ? webDeadline : new Date(this.store.clock.now().getTime() + providerDeadline).toISOString();
    const created = await db.query(insertIgnore(db.dialect ?? "sqlite", "browser_authorizations",
      ["id","status","config","tab_id","expires","next_poll","poll_seconds","detail"], ["id"], Array(8).fill("?")))
      .run(id, "created", JSON.stringify(spec), "", expires, 0, 5, "");
    const existing = await db.query<Ticket>("SELECT * FROM browser_authorizations WHERE id=?").get(id);
    let reopened = false;
    if (existing?.status === "failed" && spec.mode !== "web") {
      await db.query("UPDATE browser_authorizations SET status='created',config=?,tab_id='',next_poll=0,expires=?,detail='' WHERE id=? AND status='failed'")
        .run(JSON.stringify(spec),expires,id);
      reopened = Boolean((await db.query("UPDATE human_action_cards SET status='open',expires_at=?,updated_at=?,claim_token=NULL,claimed_by=NULL WHERE source_ref=? AND kind='browser_authorization' AND status IN ('cancelled','rejected','expired')")
        .run(expires,this.store.timestamp(),id)).changes);
      // A retry must navigate a new tab so an old challenge cannot satisfy the new request.
      if (existing.tab_id && this.chrome.status().enabled) await this.chrome.closeTab(spec.accountId,existing.tab_id).catch(()=>{});
      existing.status="created"; existing.config=JSON.stringify(spec);
    }
    if (!existing || JSON.stringify(storedSpec(existing.config)) !== JSON.stringify(spec)) throw Error("当前申请已绑定其他授权参数");
    const project = await store.getProject(spec.projectId);
    const card = await store.createHumanActionCard({ kind: "browser_authorization", title: "浏览器授权", summary: spec.name,
      sourceRef: id, projectId: spec.projectId, businessSystemId: project?.businessSystemId, idempotencyKey: "browser-auth:" + id,
      expiresAt: spec.mode === "web" ? null : existing.expires, payload: { authorizationId: id, accountId: spec.accountId, name: spec.name }, answerSchema: {} });
    if (created.changes || reopened) await store.appendEvent(reopened ? "human-action.updated" : "human-action.created",
      { id: card.id, kind: card.kind, status: card.status, projectId: spec.projectId });
    if (afterCommit) afterCommit(() => this.startWatching());
    else this.startWatching();
    return { id, cardId: card.id, status: existing.status };
  }

  async configureVerification(id: string, input: unknown, store: Store = this.store, afterCommit?: (wake: () => void) => void) {
    const row = await store.db.query<Ticket>("SELECT * FROM browser_authorizations WHERE id=?").get(id);
    if (!row || row.status !== "pending") throw Error("此授权事项当前无法修改验证页面");
    const spec = storedSpec(row.config);
    if (spec.mode !== "web") throw Error("仅网页登录可以登记验证页面");
    const match = loginMatch(input, !!this.options.localTest);
    if (match.origin !== webBusinessOrigin(spec) && (spec.businessOrigin || match.origin !== new URL(spec.entry).origin)) {
      throw Error("验证页面需要使用已登记的站点");
    }
    const updated = await store.db.query(`UPDATE browser_authorizations SET config=?,detail='' WHERE id=? AND status='pending' AND config=?`)
      .run(JSON.stringify({ ...spec, match }), id, row.config);
    if (!updated.changes) throw Error("此授权事项当前无法修改验证页面");
    const refresh = () => { this.verificationTabs.delete(id); this.transitioned(); };
    if (afterCommit) afterCommit(refresh);
    else refresh();
    return { updated: true as const };
  }

  async progress(id: string, includeAdminPath = false): Promise<WebVerificationProgress | undefined> {
    const row = await this.row(id);
    if (row) return verificationProgress(row, storedSpec(row.config), includeAdminPath);
  }

  private async reconcileLegacyWebCards() {
    const db = this.store.db;
    const rows = await db.query<Ticket & {card_id: string; card_status: string; card_expires: string | null}>(`
      SELECT ticket.*,card.id AS card_id,card.status AS card_status,card.expires_at AS card_expires
      FROM browser_authorizations AS ticket JOIN human_action_cards AS card ON card.source_ref=ticket.id
      WHERE card.kind='browser_authorization' AND card.idempotency_key LIKE 'browser-auth:%'
        AND card.idempotency_key NOT LIKE '%:expiry:%'
        AND card.status IN ('open','claimed','expired','rejected')
        AND ticket.status IN ('created','opening','pending','verified','failed')
        AND (ticket.expires<>? OR card.expires_at IS NOT NULL)
    `).all(webDeadline);
    for (const row of rows) {
      const spec = JSON.parse(row.config) as LoginSpec;
      if (spec.mode !== "web") continue;
      const at = this.store.timestamp();
      const expired = row.expires <= at;
      const recoverableFailure = row.detail === authorizationExpired || row.detail === cardEnded;
      if (row.status === "failed" && (!expired || !recoverableFailure)) continue;
      if (row.card_status === "rejected" && (!expired || !recoverableFailure)) continue;
      if (row.card_status === "expired" && !expired && (!row.card_expires || row.card_expires > at)) continue;
      const signal = await getPendingBusinessResourceSignal(db, spec.signalId);
      if (!signal || signal.project_id !== spec.projectId || !signal.names.includes(spec.name)) continue;
      const decided = await db.query(`
        SELECT 1 FROM business_resource_resolutions WHERE signal_id=? AND name=?
        UNION ALL
        SELECT 1 FROM business_resource_grants AS binding
        JOIN operator_foreman_signals AS signal ON signal.id=? AND signal.unit_id=binding.unit_id
        WHERE binding.binding_name=? AND binding.updated_at>=signal.created_at
      `).get(spec.signalId,spec.name,spec.signalId,spec.name);
      if (decided || await db.query(`SELECT 1 FROM human_action_cards
        WHERE source_ref=? AND kind='browser_authorization' AND status IN ('cancelled','applied','answered','validated')`).get(row.id)) continue;

      const status = row.status === "failed" ? (row.tab_id ? "pending" : "created") : row.status;
      if (row.tab_id && !await this.privateData(row.id)) {
        await this.vault.put(key(row.id), JSON.stringify({startUrl:spec.entry}));
      }
      const card = await db.query(`UPDATE human_action_cards SET
        status=CASE WHEN status IN ('expired','rejected') THEN 'open' ELSE status END,
        answer=CASE WHEN status IN ('expired','rejected') THEN NULL ELSE answer END,
        answered_by=CASE WHEN status IN ('expired','rejected') THEN NULL ELSE answered_by END,
        expires_at=NULL,updated_at=?
        WHERE id=? AND project_id=? AND status=?`).run(at,row.card_id,spec.projectId,row.card_status);
      if (!card.changes) continue;
      // Earlier expiry sweeps could issue an additional copy. Keep the original card and its history.
      await db.query(`UPDATE human_action_cards SET status='expired', expires_at=NULL, claim_token=NULL,
        claimed_by=NULL,claim_expires_at=NULL,updated_at=? WHERE source_ref=? AND kind='browser_authorization'
        AND idempotency_key LIKE ? AND status IN ('open','claimed')`).run(at,row.id,`browser-auth:${row.id}:expiry:%`);
      const repaired = await db.query(`
        UPDATE browser_authorizations SET status=?,expires=?,detail=? WHERE id=? AND status=? AND expires=?`)
        .run(status,webDeadline, recoverableFailure ? "" : row.detail,row.id,row.status,row.expires);
      if (repaired.changes) {
        await this.store.appendEvent("human-action.updated",{id:row.card_id,kind:"browser_authorization",
          status:row.card_status === "expired" || row.card_status === "rejected" ? "open" : row.card_status,projectId:spec.projectId});
        this.options.changed?.();
      }
    }
  }
  private async linkedTabs(accountId: string, tabId: string) {
    return relatedAuthorizationTabs(await this.chrome.tabs(accountId),tabId);
  }
  private preferredTabs<T extends {id: string}>(id: string, tabs: T[]): T[] {
    const preferred = this.verificationTabs.get(id);
    const tab = tabs.find(candidate => candidate.id === preferred);
    return tab ? [...tabs.filter(candidate => candidate.id !== preferred), tab] : tabs;
  }
  private async privateData(id: string): Promise<PrivateLogin | undefined> {
    const value = await this.vault.get(key(id));
    return value ? JSON.parse(value) as PrivateLogin : undefined;
  }
  async withAuthorizationTab<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tabWork.get(id);
    const next = (previous ?? Promise.resolve()).catch(() => undefined).then(work);
    this.tabWork.set(id,next);
    try { return await next; }
    finally { if (this.tabWork.get(id) === next) this.tabWork.delete(id); }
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
    }
    const login = data;
    await this.withAuthorizationTab(row.id, async () => {
      if ((await this.row(row.id))?.status !== "opening") return;
      await this.vault.put(key(row.id), JSON.stringify(login));
      const tab = await this.chrome.openAuthorizationEntry(spec.accountId, login.startUrl, row.id);
      const opened = await this.store.db.query("UPDATE browser_authorizations SET status='pending',tab_id=?,next_poll=?,poll_seconds=?,expires=? WHERE id=? AND status='opening'")
        .run(tab.id, this.store.clock.now().getTime()+interval*1000,interval,expires,row.id);
      if (!opened.changes) return;
      this.transitioned();
      await this.chrome.watchAuthorizationDialog?.(spec.accountId, tab.id);
    });
  }
  async location(id: string, store: Store = this.store) {
    const row = await store.db.query<Ticket>("SELECT * FROM browser_authorizations WHERE id=?").get(id);
    if (!row) throw Error("授权事项不存在");
    const spec = JSON.parse(row.config) as LoginSpec;
    const secret = row.status === "pending" && spec.mode === "device" ? await this.privateData(id) : undefined;
    const tabs = row.tab_id && row.status === "pending" && this.chrome.status().state === "ready"
      ? await this.linkedTabs(spec.accountId,row.tab_id) : [];
    return { id, accountId: spec.accountId, tabId: row.status === "cancelled" ? "" : this.preferredTabs(id,tabs).at(-1)?.id ?? row.tab_id, status: row.status, detail: row.detail,
      userCode: secret?.userCode, canEnterCode: !!spec.codeSelector && row.status === "pending" };
  }
  async cardStatus(id: string, canProject: (id: string) => boolean | Promise<boolean>, showDeviceCode: boolean): Promise<BrowserAuthorizationStatus | undefined> {
    const row = await this.find(id);
    if (!row) return;
    const spec = storedSpec(row.config);
    const card = await this.store.db.query<{ status: string; project_id: string }>(`SELECT status,project_id FROM human_action_cards
      WHERE source_ref=? AND kind='browser_authorization'`).get(id);
    if (!card || card.project_id !== spec.projectId || !await canProject(spec.projectId)) return;

    let stage: BrowserAuthorizationStatus["stage"];
    const chrome = this.chrome.status();
    if (row.status === "cancelled" || card.status === "cancelled") stage = "cancelled";
    else if (row.status === "applied") stage = "applied";
    else if (card.status === "expired" || row.expires <= this.store.timestamp()) stage = "expired";
    else if (row.status === "failed" || card.status === "rejected" || chrome.state === "failed") stage = "failed";
    else if (["verified","exchanging","finishing"].includes(row.status)) stage = "verifying";
    else if (!chrome.enabled) stage = "disabled";
    else if (row.status !== "pending") stage = "preparing";
    else stage = "waiting";

    const device = spec.mode === "device" && stage === "waiting" ? await this.privateData(id) : undefined;
    const userCode = device?.userCode;
    const pending = stage === "waiting";
    const tabs = pending && row.tab_id ? await this.liveLinkedTabs(spec.accountId,row.tab_id) : [];
    const current = this.preferredTabs(id,tabs).at(-1);
    const origin = new URL(current?.url?.startsWith("https://") || current?.url?.startsWith("http://") ? current.url : device?.startUrl ?? spec.entry).origin;
    const dialog = current ? await this.chrome.watchAuthorizationDialog?.(spec.accountId, current.id).catch(() => undefined) : undefined;
    const humanVerification = showDeviceCode && current && !dialog
      && await this.chrome.authorizationNeedsHumanVerification?.(spec.accountId, current.id).catch(() => false);
    const buttons = showDeviceCode && pending && current && !dialog ? await this.actions.publicState(id,current.id) : {};
    const canFocus = Boolean(showDeviceCode && pending && current &&
      await this.chrome.canFocusAuthorization?.(spec.accountId, current.id));
    const nativeDesktop = Boolean(showDeviceCode && pending && this.chrome.hasNativeDesktop());
    const nativeFocused = Boolean(showDeviceCode && pending && this.chrome.hasNativeHandoff?.(spec.accountId, id));
    const verification = ["waiting", "verifying", "preparing", "disabled"].includes(stage)
      ? verificationProgress(row,spec,showDeviceCode) : undefined;
    const canOpenVerification = showDeviceCode && pending && spec.mode === "web" && Boolean(spec.match)
      && ["open", "claimed"].includes(card.status) && chrome.state === "ready";
    const canConfirmLogin = showDeviceCode && pending && ["open", "claimed"].includes(card.status) && chrome.state === "ready"
      && tabs.some(tab => new URL(tab.url).origin === webBusinessOrigin(spec));
    return { stage, mode: spec.mode, origin, ...buttons,
      ...(showDeviceCode && pending && { canFocus, nativeFocused, popup: Boolean(current?.openerId) }),
      ...(nativeDesktop && { nativeDesktop }),
      ...(humanVerification && { humanVerification }),
      ...(canOpenVerification && { canOpenVerification }),
      ...(canConfirmLogin && { canConfirmLogin }),
      ...(showDeviceCode && pending && spec.mode === "web" && !spec.match && !current && !canConfirmLogin
        && chrome.state === "ready" && { needsLoginPage: true }),
      ...(verification && { verification }),
      ...(showDeviceCode && dialog && { dialog }),
      ...(showDeviceCode && userCode && /^[A-Z0-9 -]{4,32}$/i.test(userCode) && { userCode }) };
  }
  private async liveLinkedTabs(accountId: string, tabId: string) {
    const tabs = await this.linkedTabs(accountId, tabId);
    if (!this.chrome.hasLiveAuthorizationTab) return tabs;
    const live = await Promise.all(tabs.map(tab => this.chrome.hasLiveAuthorizationTab(accountId,tab.id)));
    return tabs.filter((_, index) => live[index]);
  }
  async canConfirmLogin(id: string): Promise<boolean> {
    const row = await this.row(id);
    if (row?.status !== "pending" || !row.tab_id || this.chrome.status().state !== "ready") return false;
    const spec = storedSpec(row.config);
    const origin = webBusinessOrigin(spec);
    return Boolean(origin && (await this.liveLinkedTabs(spec.accountId,row.tab_id)).some(tab => new URL(tab.url).origin === origin));
  }
  async confirmLogin(id: string, projectId: string): Promise<"confirmed" | "denied" | "conflict"> {
    return this.withAuthorizationTab(id,async () => {
      const db = this.store.db;
      const row = await this.row(id);
      if (!row) return "denied";
      const spec = storedSpec(row.config);
      const origin = webBusinessOrigin(spec);
      if (spec.projectId !== projectId || !origin) return "denied";
      const card = await db.query<{status: string; answered_by: string | null}>(`SELECT status,answered_by FROM human_action_cards
        WHERE source_ref=? AND kind='browser_authorization' AND idempotency_key=? AND project_id=?`).get(id,cardKey(id),projectId);
      if (!card) return "denied";
      if (row.status === "applied" && card.status === "applied" && card.answered_by === "admin") return "confirmed";
      if (["verified","finishing"].includes(row.status) && row.detail === adminLoginConfirmation
        && ["open","claimed"].includes(card.status)) return "confirmed";
      if (row.status !== "pending" || row.expires <= this.store.timestamp() || !["open","claimed"].includes(card.status)
        || this.chrome.status().state !== "ready" || !row.tab_id) return "conflict";
      const pendingSignal = async () => {
        const signal = await getPendingBusinessResourceSignal(db,spec.signalId);
        return signal?.project_id === projectId && signal.names.includes(spec.name);
      };
      if (!await pendingSignal()) return "denied";
      const tabs = this.preferredTabs(id,await this.liveLinkedTabs(spec.accountId,row.tab_id));
      for (const tab of tabs.reverse()) {
        if (new URL(tab.url).origin !== origin) continue;
        const live = await this.chrome.observe(spec.accountId,tab.id).catch(() => undefined);
        if (!live || new URL(live.url).origin !== origin) continue;
        if (!await pendingSignal()) return "denied";
        const confirmed = await db.query(`UPDATE browser_authorizations SET status='verified',tab_id=?,detail=?
          WHERE id=? AND status='pending' AND config=? AND tab_id=? AND expires>? AND ${activeCard}`)
          .run(tab.id,adminLoginConfirmation,id,row.config,row.tab_id,this.store.timestamp(),cardKey(id));
        if (!confirmed.changes) return "conflict";
        this.verificationTabs.delete(id);
        this.stopLoginWatch(id);
        this.transitioned();
        return "confirmed";
      }
      return "conflict";
    });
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
    return { accountId: spec.accountId, tabIds: this.preferredTabs(id,related).map(tab => tab.id) };
  }
  async focusNative(id: string, tabId?: string, current = async () => true): Promise<{ focused: true }> {
    const {accountId, tabIds} = await this.nativeTabScope(id);
    const row = await this.row(id);
    const login = await this.privateData(id);
    let preferred = tabId ? tabIds.find(related => related === tabId) : tabIds.at(-1) ?? row?.tab_id;
    if (!preferred) throw Error("找不到此授权关联的浏览器标签页");
    if (!await current()) throw Error("此授权事项当前无法打开浏览器");
    const entry = login && { url: login.startUrl, current };
    let reopened: boolean;
    try {
      reopened = await this.chrome.focusAuthorization(accountId, preferred, id, entry);
    } catch (error) {
      if ((error as {code?: string}).code !== "BROWSER_TAB_MISSING") throw error;
      const fallback = (await this.nativeTabScope(id)).tabIds.at(-1);
      if (!fallback || fallback === preferred) throw error;
      preferred = fallback;
      reopened = await this.chrome.focusAuthorization(accountId, preferred, id, entry);
    }
    if (reopened) await this.actions.invalidate(id);
    await this.chrome.watchAuthorizationDialog?.(accountId, preferred).catch(() => undefined);
    this.nativeAccounts.set(id, accountId);
    if ((await this.row(id))?.status !== "pending") this.releaseNative(id);
    this.transitioned();
    return { focused: true };
  }
  async openAuthorizationTab(id: string, current: () => Promise<boolean>): Promise<string> {
    const {accountId,tabIds} = await this.nativeTabScope(id);
    if (!await current()) throw Error("此授权事项当前无法打开浏览器");
    if (tabIds.length) return tabIds.at(-1)!;
    const row = await this.row(id);
    const entry = await this.privateData(id);
    if (!entry || !row?.tab_id || row.status !== "pending" || !await current()) throw Error("此授权事项当前无法打开浏览器");
    await this.actions.invalidate(id);
    return this.withAuthorizationTab(id, async () => {
      if (!await current()) throw Error("此授权事项当前无法打开浏览器");
      const reopened = await this.chrome.openAuthorizationEntry(accountId,entry.startUrl,row.tab_id);
      await this.chrome.watchAuthorizationDialog?.(accountId,reopened.id);
      return reopened.id;
    });
  }
  async openVerification(id: string, current: () => Promise<boolean>): Promise<{ opened: true }> {
    return this.withAuthorizationTab(id, async () => {
      const row = await this.row(id);
      if (!row?.tab_id || row.status !== "pending" || !await current()) throw Error("此授权事项当前无法打开验证页面");
      const spec = storedSpec(row.config);
      if (spec.mode !== "web" || !spec.match) throw Error("此授权事项没有验证页面");
      const match = loginMatch(spec.match, !!this.options.localTest);
      const address = match.origin + match.pathPrefix;
      const tabs = await this.liveLinkedTabs(spec.accountId,row.tab_id);
      const existing = tabs.filter(tab => tab.url === address).at(-1);
      const tab = existing ?? await this.chrome.openAuthorizationVerification(spec.accountId,address,
        "verify-" + digest(JSON.stringify([id,address])),row.tab_id,current);
      if (!await current()) throw Error("此授权事项当前无法打开验证页面");
      if (this.preferredTabs(id,tabs).at(-1)?.id !== tab.id) await this.actions.invalidate(id);
      this.verificationTabs.set(id,tab.id);
      this.transitioned();
      return { opened: true };
    });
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
  async cancel(id: string, projectId: string, by: string, cardId?: string): Promise<"cancelled" | "conflict" | "denied"> {
    const db = this.store.db;
    const row = await this.row(id);
    if (!row || (JSON.parse(row.config) as LoginSpec).projectId !== projectId) return "denied";
    const card = await db.query<{id: string; status: string}>(`SELECT id,status FROM human_action_cards
      WHERE source_ref=? AND kind='browser_authorization' AND idempotency_key=? AND project_id=?`)
      .get(id,cardKey(id),projectId);
    if (!card || (cardId && card.id !== cardId)) return "denied";
    if (row.status !== "cancelled") {
      const won = await db.query(`UPDATE browser_authorizations SET status='cancelled',detail=?,next_poll=? WHERE id=?
        AND (status IN ('created','opening','pending','exchanging','verified') OR (status='failed' AND ?='cancelled'))
        AND EXISTS (SELECT 1 FROM human_action_cards WHERE id=? AND status IN ('open','claimed','cancelled'))`)
        .run(authorizationCancelled,Math.max(1,this.store.clock.now().getTime()),id,card.status,card.id);
      if (!won.changes && (await this.row(id))?.status !== "cancelled") return "conflict";
    }
    this.stopLoginWatch(id);
    this.releaseNative(id);
    this.options.changed?.();
    try { await this.markCancelledCard(id,projectId,by); }
    finally { this.wake(); }
    return "cancelled";
  }
  private async markCancelledCard(id: string, projectId: string, by: string) {
    const db = this.store.db;
    // A direct ticket is keyed by its Operator signal. Replay during cleanup after a restart.
    const wait = await getPendingBusinessResourceSignal(db,id);
    if ((wait?.operatorLogin || wait?.ordinary) && wait.project_id === projectId) await this.store.cancelOperatorLogin(wait);
    const card = await db.query<{id:string; business_system_id:string | null}>(`SELECT id,business_system_id FROM human_action_cards
      WHERE source_ref=? AND kind='browser_authorization' AND idempotency_key=? AND project_id=?`).get(id,cardKey(id),projectId);
    if (!card) return;
    const changed = await db.query(`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claimed_by=NULL,
      claim_expires_at=NULL,answer=?,answered_by=?,updated_at=? WHERE source_ref=? AND kind='browser_authorization'
      AND project_id=? AND status IN ('open','claimed')`)
      .run(JSON.stringify({action:"cancel"}),by,this.store.timestamp(),id,projectId);
    if (changed.changes) await this.store.appendEvent("human-action.updated",{id:card.id,kind:"browser_authorization",status:"cancelled",projectId,businessSystemId:card.business_system_id});
  }
  private async cleanupCancelled(row: Ticket, spec: LoginSpec) {
    await this.markCancelledCard(row.id,spec.projectId,"browser");
    await this.withAuthorizationTab(row.id, async () => {
      await this.chrome.closeAuthorizationTabs(spec.accountId,row.id,row.id);
      if (row.tab_id && row.tab_id !== row.id) await this.chrome.closeAuthorizationTabs(spec.accountId,row.tab_id,row.id);
      await this.actions.invalidate(row.id);
      await this.vault.delete(key(row.id));
      await this.vault.delete("vault://browser/token/" + row.id);
      await this.store.db.query("UPDATE browser_authorizations SET next_poll=0 WHERE id=? AND status='cancelled'").run(row.id);
    });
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
  private async fail(id: string, message: string, end = false) {
    const changed = await this.store.db.query(`UPDATE browser_authorizations SET status='failed',detail=? WHERE id=?
      AND (status IN ('created','opening','pending','exchanging') OR (?=1 AND status IN ('verified','finishing')))`).run(message,id,end ? 1 : 0);
    if (!changed.changes) return;
    this.stopLoginWatch(id);
    this.verificationTabs.delete(id);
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
    const acquired = await this.store.db.query(`UPDATE browser_authorizations SET status='exchanging',next_poll=?
      WHERE id=? AND status='pending' AND ${activeCard}`).run(this.store.clock.now().getTime()+20000,id,cardKey(id));
    if (!acquired.changes) return false;
    try {
      const result = await postForm(spec.oauth.tokenUrl, { grant_type:"authorization_code", client_id:spec.oauth.clientId,
        redirect_uri:spec.oauth.redirectUri,code,code_verifier:data.verifier },this.options.send ?? fetch);
      return await this.saveToken(id,result,"exchanging");
    } catch { await this.fail(id,"授权码交换未成功，请重新授权"); return false; }
  }
  private async saveToken(id: string, result: Record<string,unknown>, expected: "exchanging" | "pending") {
    const token = field(result.access_token, 16384);
    return this.withAuthorizationTab(id, async () => {
      if ((await this.row(id))?.status !== expected) return false;
      const ref = "vault://browser/token/" + id;
      await this.vault.put(ref,JSON.stringify({ access_token:token,
        ...(typeof result.refresh_token === "string" && {refresh_token:result.refresh_token}),
        ...(Number(result.expires_in)>0 && {expiresAt:this.store.clock.now().getTime()+Number(result.expires_in)*1000}) }));
      const saved = await this.store.db.query(`UPDATE browser_authorizations SET status='verified' WHERE id=?
        AND status=? AND ${activeCard}`).run(id,expected,cardKey(id));
      if (!saved.changes) {
        if ((await this.row(id))?.status === "cancelled") await this.vault.delete(ref);
        return false;
      }
      this.transitioned();
      return true;
    });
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
    this.releaseNative(row.id);
    this.options.beforeResume?.(row.id);
    const disposition = await this.complete(spec,secretId);
    if (disposition === "ended") { await this.fail(row.id,"原任务已结束或已经使用其他资源",true); return; }
    const detail = disposition === "waiting" ? "已授权，等待其余资源" : disposition === "paused" ? "已授权，原任务仍处于暂停状态" : "已授权，原任务已恢复";
    const administratorConfirmed = spec.mode === "web" && row.detail === adminLoginConfirmation;
    await db.query(`UPDATE human_action_cards SET status='applied',answer=?,answered_by=?,updated_at=?
      WHERE source_ref=? AND kind='browser_authorization' AND idempotency_key=? AND status IN ('open','claimed')`)
      .run(JSON.stringify({state:"available",...(administratorConfirmed && {confirmedBy:"admin"})}),
        administratorConfirmed ? "admin" : "browser",this.store.timestamp(),row.id,cardKey(row.id));
    const done = await db.query("UPDATE browser_authorizations SET status='applied',next_poll=?,detail=? WHERE id=? AND status='finishing'").run(renewAt,detail,row.id);
    if (done.changes) {
      this.releaseNative(row.id);
      await this.store.appendEvent("human-action.updated",{kind:"browser_authorization",status:"applied",projectId:spec.projectId});
      this.transitioned();
    }
    await this.vault.delete(key(row.id));
  }
  private async settle(row: Ticket, spec: LoginSpec) {
    this.stopLoginWatch(row.id);
    if (this.settling.has(row.id)) return;
    this.settling.add(row.id);
    try {
      if (row.status === "verified") {
        const claimed = await this.store.db.query(`UPDATE browser_authorizations SET status='finishing',next_poll=?
          WHERE id=? AND status='verified' AND ${activeCard}`)
          .run(this.store.clock.now().getTime(),row.id,cardKey(row.id));
        if (!claimed.changes) return;
        this.transitioned();
      }
      await this.finish(row,spec);
    } finally { this.settling.delete(row.id); }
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
  // Keep web checks separate from OAuth renewal. A failed probe never queues a login or changes a grant.
  private async checkWebSessions() {
    const now = this.store.clock.now().getTime();
    if (!this.chrome.sessionHealth || this.chrome.status().state !== "ready" || this.stopped || now < this.nextHealthCheck) return;
    this.nextHealthCheck = now + 300_000;
    const db = this.store.db;
    const rows = await db.query<Pick<Ticket,"id"|"config"|"tab_id"> & HealthRuleRow>(`
      SELECT t.id,t.config,t.tab_id,h.rule_json,h.revision_id ${healthScopeSql(db)}
      LEFT JOIN browser_session_health_rules h ON h.authorization_id=t.id
      WHERE t.id>? AND (s.requested_action='browser.authorization.request' OR h.authorization_id IS NOT NULL)
      ORDER BY t.id LIMIT 17`).all(this.healthCursor);
    this.healthCursor = rows.length > 16 ? rows[15].id : "";
    for (const row of rows.slice(0,16)) {
      if (this.stopped) break;
      const spec = storedSpec(row.config);
      if (!this.chrome.hasAccount(spec.accountId)) continue;
      const origin = webBusinessOrigin(spec);
      if (origin) await this.chrome.sessionHealth(spec.accountId,row.tab_id,origin,sessionMarker(row,spec),true,row.revision_id);
    }
  }
  async tick() {
    if (!this.reconciledWebCards) {
      await this.reconcileLegacyWebCards();
      this.reconciledWebCards = true;
    }
    const db = this.store.db;
    const rows = await db.query<Ticket>(`SELECT * FROM browser_authorizations
      WHERE status IN ('created','opening','pending','exchanging','verified','finishing')
      OR (status='cancelled' AND next_poll>0) OR (status='applied' AND next_poll>0 AND next_poll<=?)
      ORDER BY expires`).all(this.store.clock.now().getTime());
    for (const row of rows) {
      if (this.stopped) return;
      try {
        const spec = storedSpec(row.config);
        if (row.status === "applied") { await this.renew(row,spec); continue; }
        if (row.status === "cancelled") { await this.cleanupCancelled(row,spec); continue; }
        if (row.status === "finishing") { await this.settle(row,spec); continue; }
        const card = await db.query<{status:string}>("SELECT status FROM human_action_cards WHERE source_ref=? AND kind='browser_authorization' AND idempotency_key=?").get(row.id,`browser-auth:${row.id}`);
        if (!card) continue;
        if (card.status === "cancelled") { await this.cancel(row.id,spec.projectId,"browser"); continue; }
        if (["expired","rejected"].includes(card.status)) { await this.fail(row.id,cardEnded,true); continue; }
        if (row.status === "verified") { await this.settle(row,spec); continue; }
        if (Date.parse(row.expires) <= this.store.clock.now().getTime()) { await this.fail(row.id,authorizationExpired); continue; }
        if (row.status === "exchanging") {
          if (Number(row.next_poll) <= this.store.clock.now().getTime()) {
            if (await this.vault.has("vault://browser/token/" + row.id)) await db.query(`UPDATE browser_authorizations
              SET status='verified' WHERE id=? AND status='exchanging' AND ${activeCard}`).run(row.id,cardKey(row.id));
            else await this.fail(row.id,"授权交换中断，请重新授权");
          }
          continue;
        }
        if (this.chrome.status().state !== "ready") continue;
        if (row.status === "created" || row.status === "opening") {
          // Operator tickets commit with the wait. Provision their isolated profile only after commit.
          if (spec.mode === "web" && spec.signalId === row.id && spec.accountId.startsWith("web-")) {
            const signal = await getPendingBusinessResourceSignal(db, spec.signalId);
            if (!signal || signal.project_id !== spec.projectId || signal.required_resource !== spec.name) {
              await this.cancel(row.id, spec.projectId, "browser");
              continue;
            }
            if (!this.chrome.hasAccount(spec.accountId)) {
              this.chrome.createAccount({ id: spec.accountId, name: new URL(spec.entry).hostname.slice(0, 120) });
            }
          }
          const claimed = await db.query("UPDATE browser_authorizations SET status='opening',next_poll=? WHERE id=? AND (status='created' OR (status='opening' AND next_poll<=?))").run(this.store.clock.now().getTime()+30000,row.id,this.store.clock.now().getTime());
          if (claimed.changes) await this.prepare(row,spec);
          continue;
        }
        if (spec.mode !== "web" && row.tab_id) {
          const initiation = await this.privateData(row.id);
          if (initiation) await this.withAuthorizationTab(row.id, async () => {
            if ((await this.row(row.id))?.status === "pending") await this.chrome.openTab(spec.accountId,initiation.startUrl,row.tab_id,true);
          });
        }
        const match = webVerificationMatch(spec);
        if (match) {
          const tabs = await this.linkedTabs(spec.accountId,row.tab_id);
          let pageFound = false;
          let verified = false;
          for (const tab of tabs.reverse()) {
            const live = await this.withAuthorizationTab(row.id, async () => {
              if ((await this.row(row.id))?.status !== "pending") return;
              return this.chrome.openTab(spec.accountId,undefined,tab.id,true);
            });
            if (!live) break;
            if (!verificationPage(live.url,match)) continue;
            pageFound = true;
            if (await this.chrome.watchAuthorizationDialog?.(spec.accountId,tab.id)) continue;
            let observer = this.loginWatches.get(row.id);
            if (!observer) this.loginWatches.set(row.id, observer = new AbortController());
            await this.chrome.watchLogin?.(spec.accountId,tab.id,match,observer.signal);
            if ((await this.row(row.id))?.status !== "pending" || this.stopped) {
              this.stopLoginWatch(row.id);
              break;
            }
            const observation = await this.chrome.observe(spec.accountId,tab.id,match);
            if (!observation.matches || !verificationPage(observation.url,match)) continue;
            const updated = await db.query(`UPDATE browser_authorizations SET status='verified',tab_id=?,detail=''
              WHERE id=? AND status='pending' AND config=? AND tab_id=? AND ${activeCard}`).run(tab.id,row.id,row.config,row.tab_id,cardKey(row.id));
            if (updated.changes) {
              this.stopLoginWatch(row.id);
              this.verificationTabs.delete(row.id);
              this.transitioned();
            }
            verified = true;
            break;
          }
          const detail = pageFound ? "account_marker_missing" : "no_verification_page";
          if (!verified && row.detail !== detail) {
            const updated = await db.query("UPDATE browser_authorizations SET detail=? WHERE id=? AND status='pending' AND config=? AND detail=?")
              .run(detail,row.id,row.config,row.detail);
            if (updated.changes) this.transitioned();
          }
        } else if (spec.mode === "device" && spec.oauth && Number(row.next_poll)<=this.store.clock.now().getTime()) {
          const locked = await db.query("UPDATE browser_authorizations SET next_poll=? WHERE id=? AND status='pending' AND next_poll=?")
            .run(this.store.clock.now().getTime()+Math.max(15,Number(row.poll_seconds))*1000,row.id,row.next_poll);
          if (!locked.changes) continue;
          const data = await this.privateData(row.id);
          if (!data?.deviceCode) continue;
          const result = await postForm(spec.oauth.tokenUrl,{grant_type:"urn:ietf:params:oauth:grant-type:device_code",client_id:spec.oauth.clientId,device_code:data.deviceCode},this.options.send ?? fetch);
          if (result.access_token) await this.saveToken(row.id,result,"pending");
          else if (result.error === "slow_down" || result.error === "authorization_pending") {
            const seconds = Number(row.poll_seconds)+(result.error === "slow_down" ? 5 : 0);
            await db.query("UPDATE browser_authorizations SET poll_seconds=?,next_poll=? WHERE id=? AND status='pending'").run(seconds,this.store.clock.now().getTime()+seconds*1000,row.id);
          } else await this.fail(row.id,"设备授权已拒绝或过期");
        }
      } catch { this.failedWork = true; }
    }
    await this.checkWebSessions();
  }
}
