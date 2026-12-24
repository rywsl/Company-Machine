import { canonicalBytes, digestBytes, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import type { LoginSpec } from "./browser-authorization";
import { sessionMarker, type HealthRuleRow } from "./browser-session-health";
import { adminLoginConfirmation, relatedAuthorizationTabs, verificationPage, webBusinessOrigin, webVerificationMatch, type WebLoginMatch } from "./browser-verification";
import type { AttemptBrowserVision, BrowserScreenshot } from "./browser-vision";
import type { BrowserAction, BrowserActionResult, BrowserCondition, ManagedBrowser } from "./managed-browser";
import type { CaptchaScan } from "./browser-captcha";
import { browserBatchLimits, browserCapabilities, browserCapabilityOperations, performBrowserCapability, scriptAction } from "./browser-capabilities";
import type { BusinessUnit } from "./models";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { trackUnitCall } from "./unit-recovery";
import { perceptionQuery, type BrowserPerceptionHost } from "./browser-perception";
import { UiExperienceStore, observeUiExperience, type UiExperienceHooks, type UiExperienceMatcher } from "./ui-experience";

export const browserMachineSchema = `
  CREATE TABLE IF NOT EXISTS browser_machine_recipes (
    machine_id VARCHAR(192) NOT NULL, id VARCHAR(71) NOT NULL, parent_id VARCHAR(71), recipe TEXT NOT NULL,
    PRIMARY KEY(machine_id,id)
  );
  CREATE TABLE IF NOT EXISTS browser_machine_heads (
    machine_id VARCHAR(192) PRIMARY KEY, recipe_id VARCHAR(71) NOT NULL, generation INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS browser_machine_calls (
    id VARCHAR(71) PRIMARY KEY, revision INTEGER NOT NULL, digest VARCHAR(71) NOT NULL, state TEXT NOT NULL
  );`;

type Step =
  | { type: "navigate"; url: string }
  | { type: "click"; selector: string; receipt?: BrowserCondition }
  | { type: "fill"; selector: string; input: string }
  | { type: "press"; key: string; selector?: string; receipt?: BrowserCondition }
  | { type: "waitFor"; selector: string; timeoutMs?: number };
type Recipe = { steps: Step[]; verify: BrowserCondition };
type Definition = { accountId: string; entryUrl: string; access: "system" | "factory"; usage?: string };
type Publication = Definition & { projectId: string; name: string; recipe?: Recipe };
type Browser = Pick<ManagedBrowser, "hasAccount" | "openTab" | "incarnation" | "claim" | "release" | "perform" | "observe" | "tabs" | "subscribe" | "watchLogin"> & Partial<Pick<ManagedBrowser,"visualSource" | "sessionHealth" | "lastSessionCheck" | "hasLiveAuthorizationTab">>;
type Context = {
  machine: BusinessUnit;
  vision?: AttemptBrowserVision;
  caller: { unitId: string; unitRunId: string; runId: string; businessSystemId: string; projectId?: string };
  requestId: string;
  active: () => Promise<boolean>;
};
type CallState = {
  machineRef: string; tabId: string; recipeId: string; headGeneration: number; tabIncarnation?: string;
  phase: "running" | "needs_agent" | "completed";
  steps: Step[]; pending?: Step; candidate?: Recipe; entered?: boolean; captcha?: CaptchaScan;
  reason?: string; output?: { verified: true; recipeId: string; tabId: string };
};
type CallRow = { revision: number; digest: string; state: string };
type RecipeRow = { id: string; parent_id: string | null; recipe: string };
type SessionRow = HealthRuleRow & { id: string; config: string; tab_id: string; manually_confirmed: number; direct_grant: number; grant_version: string };

function restorableEntry(row: SessionRow, spec: LoginSpec, origin: string) {
  if (Number(row.direct_grant) !== 1 || Number(row.manually_confirmed) !== 1 || row.id !== row.tab_id ||
    spec.signalId !== row.id || spec.mode !== "web" || spec.match || !/^web-[0-9a-f-]{36}$/.test(spec.accountId)) return;
  const entry = website(spec.entry);
  if (entry?.protocol === "https:" && entry.origin === origin && !/[?#]/.test(entry.href)) return entry.href;
}

type CaptchaAction =
  | { type: "scan"; settleMs?: number }
  | { type: "look" }
  | { type: "open" }
  | { type: "clickAt"; x: number; y: number }
  | { type: "drag"; fromX: number; fromY: number; toX: number; toY: number }
  | { type: "commit" }
  | { type: "fill"; text: string; submit?: boolean };

class CaptchaHalt extends Error {
  constructor(readonly captcha: CaptchaScan) { super("captcha"); }
}

function parseCaptchaAction(value: unknown): CaptchaAction | undefined {
  if (!object(value)) return;
  const finite = (item: unknown) => typeof item === "number" && Number.isFinite(item) && item >= 0 && item <= 8192;
  if (value.type === "scan") {
    if (value.settleMs === undefined) return { type: "scan" };
    if (!Number.isFinite(value.settleMs) || Number(value.settleMs) < 0 || Number(value.settleMs) > 2000) return;
    return { type: "scan", settleMs: Number(value.settleMs) };
  }
  if (value.type === "look" || value.type === "open" || value.type === "commit") return { type: value.type };
  if (value.type === "clickAt") {
    if (!finite(value.x) || !finite(value.y)) return;
    return { type: "clickAt", x: Number(value.x), y: Number(value.y) };
  }
  if (value.type === "drag") {
    if (![value.fromX, value.fromY, value.toX, value.toY].every(finite)) return;
    return { type: "drag", fromX: Number(value.fromX), fromY: Number(value.fromY), toX: Number(value.toX), toY: Number(value.toY) };
  }
  if (value.type === "fill" && typeof value.text === "string" && value.text.length <= 1024
    && (value.submit === undefined || typeof value.submit === "boolean")) {
    return { type: "fill", text: value.text, ...(value.submit === undefined ? {} : { submit: value.submit }) };
  }
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const bounded = (value: unknown, max: number): value is string => typeof value === "string" && !!value.trim() && value.length <= max;
const digest = (value: unknown) => digestBytes(canonicalBytes(JSON.parse(JSON.stringify(value))));
const failed = (code: string, message: string) => new FactoryError(code, message);
const invalid = () => failed("BROWSER_MACHINE_INVALID", "网页 Machine 参数无效");

function website(value: unknown): URL | undefined {
  if (!bounded(value, 4096)) return;
  try {
    const url = new URL(value);
    if (!/[\r\n]/.test(value) && /^(https?):$/.test(url.protocol) && !url.username && !url.password
      && ![...url.searchParams.keys()].some((key) => /(?:secret|token|password|authorization|credential|api.?key|^code$)/i.test(key))) return url;
  } catch { /* Invalid URL. */ }
}

function condition(value: unknown, origin: string): BrowserCondition | undefined {
  if (!object(value) || value.origin !== origin || !bounded(value.selector, 512)
    || value.pathPrefix !== undefined && (!bounded(value.pathPrefix, 1024) || !value.pathPrefix.startsWith("/") || value.pathPrefix.startsWith("//"))
    || value.text !== undefined && !bounded(value.text, 512)) return;
  return { origin, selector: value.selector, pathPrefix: value.pathPrefix as string | undefined, text: value.text as string | undefined };
}

function parseStep(value: unknown, origin: string): Step | undefined {
  if (!object(value)) return;
  if (value.type === "navigate") {
    const url = website(value.url);
    if (url?.origin === origin) return { type: value.type, url: url.href };
    return;
  }
  const { type, selector } = value;
  if (!bounded(selector, 512) && !(type === "press" && selector === undefined)) return;
  const target = selector as string;
  if (type === "fill" && typeof value.input === "string" && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(value.input)) return { type, selector: target, input: value.input };
  if (type === "waitFor" && (value.timeoutMs === undefined || Number.isInteger(value.timeoutMs) && Number(value.timeoutMs) > 0 && Number(value.timeoutMs) <= 10000)) {
    return { type, selector: target, timeoutMs: value.timeoutMs as number | undefined };
  }
  const receipt = value.receipt === undefined ? undefined : condition(value.receipt, origin);
  if (value.receipt !== undefined && !receipt) return;
  if (type === "click") return { type, selector: target, receipt };
  if (type === "press" && bounded(value.key, 50)) return { type, key: value.key, selector: target, receipt };
}

function parseRecipe(value: unknown, origin: string): Recipe | undefined {
  if (!object(value) || !Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 60) return;
  const steps = value.steps.map((item) => parseStep(item, origin));
  if (steps.some((step) => !step)) return;
  const verify = condition(value.verify, origin);
  if (verify) return { steps: steps as Step[], verify };
}

function parseDefinition(value: unknown): Definition | undefined {
  if (!object(value)) return;
  const { accountId, entryUrl, access = "system", usage } = value;
  const url = website(entryUrl);
  if (typeof accountId !== "string" || !identifier.test(accountId) || !url || (access !== "system" && access !== "factory")
    || usage !== undefined && !bounded(usage, 2000)) return;
  return { accountId, entryUrl: url.href, access, usage: usage as string | undefined };
}

export function parseBrowserMachinePublication(value: unknown): Publication | undefined {
  const definition = parseDefinition(value);
  if (!definition || !object(value) || typeof value.projectId !== "string" || !identifier.test(value.projectId) || !bounded(value.name, 160)) return;
  const recipe = value.recipe === undefined ? undefined : parseRecipe(value.recipe, new URL(definition.entryUrl).origin);
  if (value.recipe !== undefined && !recipe) return;
  return { ...definition, name: value.name.trim(), projectId: value.projectId, recipe };
}

export function browserMachineDefinition(unit: BusinessUnit): Definition | undefined {
  if (unit.kind === "machine" && unit.projectId && unit.machineRef?.startsWith("browser://machine/")) return parseDefinition(unit.metadata.browserMachine);
}

function actionFor(step: Step, input: unknown): BrowserAction {
  if (step.type === "fill") {
    const text = object(input) && Object.hasOwn(input, step.input) ? input[step.input] : undefined;
    if (typeof text !== "string" || text.length > 8192) throw failed("BROWSER_MACHINE_INPUT_REQUIRED", `缺少网页流程输入项 ${step.input}`);
    return { type: "fill", selector: step.selector, text };
  }
  if (step.type === "click") return { type: "click", selector: step.selector };
  if (step.type === "press") return { type: "press", selector: step.selector, key: step.key };
  return step;
}

function sessionAction(value: unknown, origin: string): BrowserAction | undefined {
  if (!object(value)) return;
  if (value.type === "fill") {
    const hasText = Object.hasOwn(value, "text");
    const text = hasText ? value.text : value.value;
    if (!bounded(value.selector, 512) || typeof text !== "string" || text.length > 8192
      || Object.hasOwn(value, "input") || hasText && Object.hasOwn(value, "value") && value.value !== text) {
      throw failed("BROWSER_MACHINE_INVALID", "会话 fill 需要 selector 和唯一的 text 字符串（最多 8192 个字符）。input 仅用于 Machine 配方。此动作尚未执行。");
    }
    return { type: "fill", selector: value.selector, text };
  }
  if (value.type === "read" && bounded(value.selector, 512)) return { type: "read", selector: value.selector };
  const step = parseStep(value, origin);
  if (step && step.type !== "fill") return actionFor(step, null);
}

// Validate the whole list before any dispatch. A Machine step must still go through
// the recipe writer so that click/press receipts and uncertain-step state survive.
type BatchItem = { action: BrowserAction } | { step: Step };
function batchItems(value: unknown, origin: string, machine?: { input: unknown; available: number }): BatchItem[] {
  if (!Array.isArray(value) || !value.length || value.length > browserBatchLimits.maxActions) throw invalid();
  let steps = 0;
  return value.map(item => {
    if (!object(item)) throw invalid();
    if (item.type === "snapshot") return { action: { type: "snapshot" } };
    if (item.type === "script") return { action: scriptAction(item) };
    if (machine) {
      const step = parseStep(item, origin);
      if (!step || ++steps > machine.available) throw invalid();
      actionFor(step, machine.input);
      return { step };
    }
    const action = sessionAction(item, origin);
    if (!action || item.receipt !== undefined) throw invalid();
    return { action };
  });
}

async function runBatch(items: BatchItem[], clock: Clock, check: () => Promise<void>,
  perform: (action: BrowserAction) => Promise<BrowserActionResult>, step?: (value: Step) => Promise<BrowserActionResult>) {
  const started = clock.monotonic();
  const elapsed = () => Math.round((clock.monotonic() - started) * 1000);
  const results: BrowserActionResult[] = [];
  const durationsMs: number[] = [];
  let bytes = 0;
  for (const item of items) {
    const before = elapsed();
    await check();
    if (elapsed() >= browserBatchLimits.dispatchWindowMs) throw failed("BROWSER_BATCH_TIMEOUT", `批次已完成 ${results.length} 步，剩余步骤未执行`);
    try {
      const result = "step" in item ? await step!(item.step) : await perform(item.action);
      await check();
      bytes += Buffer.byteLength(JSON.stringify(result));
      if (bytes > browserBatchLimits.maxResultBytes) throw failed("BROWSER_RESULT_TOO_LARGE", "浏览器批次结果过大");
      results.push(result);
      durationsMs.push(elapsed() - before);
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      throw new FactoryError(error.code, `批次在第 ${results.length + 1} 步停止，请先核对该步执行结果。${error.message}`, error.detail);
    }
  }
  return { results, durationsMs, durationMs: elapsed() };
}

function insertOnce(db: StateDatabase | AsyncStateDatabase, table: string, columns: string, params: string, key: string) {
  return db.dialect === "mysql" ? `INSERT IGNORE INTO ${table}(${columns}) VALUES (${params})`
    : `INSERT INTO ${table}(${columns}) VALUES (${params}) ON CONFLICT(${key}) DO NOTHING`;
}

export class BrowserMachineRuntime {
  private readonly running = new Set<string>();

  constructor(private readonly db: StateDatabase | AsyncStateDatabase, private readonly browser: Browser,
    private readonly clock: Clock = new SystemClock(), private readonly matcher?:UiExperienceMatcher,
    private readonly uiHooks?:UiExperienceHooks, private readonly perception?:BrowserPerceptionHost) {}

  // Keep the long-lived authorization callback outside observation's lease,
  // snapshot and matcher scope.
  private projection(accountId:string,tabId:string,origin:string,check:()=>Promise<void>) {
    return this.browser.visualSource!(accountId,tabId,origin,async()=>{await check();return true;});
  }

  private async observation(accountId:string,tabId:string,token:string,origin:string,caller:Context["caller"],
    check:()=>Promise<void>,args:Record<string,unknown>,write:boolean,kind:"session"|"machine",resourceId:string,
    vision?:AttemptBrowserVision,grantVersion?:string){
    const {businessSystemId,unitId,projectId}=caller;
    await check();
    const query=perceptionQuery(args.perception);
    const explicit=args.perception!==undefined;
    const wants=!write&&(query.source!=="browser"||query.frame!==undefined||query.since!==undefined);
    const host=wants&&vision&&projectId&&this.browser.visualSource?this.perception:undefined;
    if(explicit && (write || ((query.frame!==undefined||query.since!==undefined)&&args.forAnnotation===true) || (wants && !host)))throw failed("BROWSER_PERCEPTION_DENIED","当前任务没有这项画面读取授权");
    if(!projectId || (!host && !this.matcher && !write && args.forAnnotation!==true)){
      if(write||args.forAnnotation===true)throw failed("UI_EXPERIENCE_SCOPE_REQUIRED","标注需要当前工位的项目授权");
      const page=await this.browser.perform(accountId,tabId,token,{type:"snapshot"});
      await check();
      return {page};
    }
    const scope={businessSystemId,unitId,projectId,origin};
    const store=new UiExperienceStore(this.db,scope,check,()=>this.clock.now().toISOString(),{
      runId:caller.runId,unitRunId:caller.unitRunId,
    });
    const binding=digest([caller.unitRunId,accountId,tabId,scope]);
    let open=true;
    let initial:{page:BrowserActionResult;document:string;layout?:number[]}|undefined;
    let captured: Uint8Array | undefined;
    let capturedAt: number | undefined;
    const read=async()=>{
      await check();
      let document="";
      const {layout,...page}=await this.browser.perform(accountId,tabId,token,{type:"snapshot",geometry:true,...(host&&{layout:true})},async frame=>{
        if(new URL(frame.url).origin!==origin || !frame.loaderId)throw failed("UI_EXPERIENCE_PAGE_CHANGED","授权页面已更换");
        document=frame.loaderId;
      });
      await check();
      const observed={page,document,layout};
      initial??=observed;
      return observed;
    };
    const capture=this.browser.visualSource?async()=>{
      if(!open)throw failed("UI_EXPERIENCE_PAGE_CHANGED","本次页面读取已结束");
      const source=await this.browser.visualSource!(accountId,tabId,origin,async()=>{
        await check();
        return open;
      });
      const sampledAt=this.clock.monotonic();
      const bytes=await source.capture();
      await check();
      // Each matcher request still takes a fresh sample. Use its last PNG
      // for fusion, so an unchanged DOM cannot attach an icon to a later image.
      if(host && !write) {
        captured=Uint8Array.from(bytes);
        capturedAt=sampledAt;
      }
      return bytes;
    }:undefined;
    try {
      // Retained versions cannot inherit current annotations or trigger a fresh
      // icon sample. The separate public page always describes the live tab.
      const matcher=query.frame===undefined?this.matcher:undefined;
      const result=await observeUiExperience({store,scope,binding,read,capture,matcher,hooks:this.uiHooks,args,write});
      await check();
      if(!host||!vision||!initial||!("page" in result)||!result.page)return result;
      const perception=await vision.perception.observe({
        host,scope:Object.freeze({businessSystemId,projectId,unitId,runId:caller.runId,unitRunId:caller.unitRunId,
          kind,resourceId,accountId,tabId,origin}),initial,page:result.page,check,read,grantVersion,captured,
        capturedAge:capturedAt===undefined?undefined:this.clock.monotonic()-capturedAt,
        incarnation:()=>this.browser.incarnation(accountId,tabId),
        source:()=>this.projection(accountId,tabId,origin,check),
      },query,explicit);
      return perception?{...result,perception}:result;
    } finally { open=false; }
  }

  hasAccount(id: string) { return this.browser.hasAccount(id); }

  /** The durable grant authorizes the confirmed tab and its registered business site. */
  private sessions(caller: Context["caller"]) {
    const field = (key: "signalId" | "projectId" | "name" | "accountId" | "mode") => this.db.dialect === "postgres"
      ? `ticket.config::jsonb ->> '${key}'` : this.db.dialect === "mysql"
        ? `JSON_UNQUOTE(JSON_EXTRACT(ticket.config,'$.${key}'))` : `json_extract(ticket.config,'$.${key}')`;
    const cardKey = this.db.dialect === "mysql" ? "CONCAT('browser-auth:',ticket.id)" : "('browser-auth:' || ticket.id)";
    return {
      sql: `SELECT ticket.id,ticket.config,ticket.tab_id,h.rule_json,h.revision_id,grant_row.updated_at AS grant_version,
        CASE WHEN ticket.id=signal.id AND ticket.status='applied' AND ticket.tab_id=ticket.id
          AND signal.source='resource_dispatch' AND signal.requested_action='browser.authorization.request'
          AND signal.status='resolved' AND signal.required_resource=grant_row.binding_name
          AND EXISTS (SELECT 1 FROM business_units u WHERE u.id=signal.unit_id AND u.kind='operator'
            AND u.project_id=signal.project_id AND u.business_system_id=signal.business_system_id)
          AND EXISTS (SELECT 1 FROM business_resource_resolutions r WHERE r.signal_id=ticket.id
            AND r.kind='browser_account' AND r.resource_id=grant_row.resource_id AND r.name=grant_row.binding_name)
          AND NOT EXISTS (SELECT 1 FROM business_resource_grants g WHERE g.kind='browser_account'
            AND g.resource_id=grant_row.resource_id AND g.revoked_at IS NULL
            AND (g.unit_id<>signal.unit_id OR g.binding_name<>grant_row.binding_name))
          THEN 1 ELSE 0 END AS direct_grant,
        CASE WHEN ticket.detail=? OR EXISTS (
          SELECT 1 FROM human_action_cards AS card WHERE card.source_ref=ticket.id
            AND card.project_id=${field("projectId")} AND card.idempotency_key=${cardKey}
            AND card.kind='browser_authorization' AND card.status='applied' AND card.answered_by='admin'
        ) THEN 1 ELSE 0 END AS manually_confirmed
        FROM browser_authorizations AS ticket
        LEFT JOIN browser_session_health_rules h ON h.authorization_id=ticket.id AND ticket.status='applied'
        JOIN operator_foreman_signals AS signal ON signal.id=${field("signalId")} AND signal.project_id=${field("projectId")}
        JOIN business_resource_grants AS grant_row ON grant_row.unit_id=signal.unit_id AND grant_row.kind='browser_account'
          AND grant_row.binding_name=${field("name")} AND grant_row.resource_id=${field("accountId")} AND grant_row.revoked_at IS NULL
        WHERE signal.unit_id=? AND signal.business_system_id=? AND ticket.status IN ('finishing','applied')
          AND ticket.tab_id<>'' AND ${field("mode")}='web'`,
      parameters: [adminLoginConfirmation,caller.unitId,caller.businessSystemId],
    };
  }

  private async hasRestoredLoginMarker(accountId: string, tabId: string, match: WebLoginMatch,
    deadline: number, check: () => Promise<void>): Promise<boolean> {
    const observer = new AbortController();
    let wake: (() => void) | undefined;
    let changed = false;
    const unsubscribe = this.browser.subscribe(kind => {
      if (kind !== "document" && kind !== "tabs" && kind !== "access") return;
      changed = true;
      wake?.();
    });
    try {
      let watching = false;
      while (true) {
        changed = false;
        await check();
        const page = await this.browser.observe(accountId,tabId,match);
        const onVerificationPage = verificationPage(page.url,match);
        if (onVerificationPage && page.matches) return true;
        const remaining = (deadline - this.clock.monotonic()) * 1000;
        if ((!onVerificationPage && page.url !== "about:blank") || remaining <= 0) return false;
        if (!watching) {
          await this.browser.watchLogin(accountId,tabId,match,observer.signal);
          watching = true;
          continue;
        }
        if (!changed) await new Promise<void>(resolve => {
          const timer = setTimeout(resolve,Math.min(remaining,250));
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = undefined;
      }
    } finally { observer.abort(); unsubscribe(); }
  }

  private async recoverSessionTab(row: SessionRow, spec: LoginSpec, check: () => Promise<void>): Promise<string | undefined> {
    const match = webVerificationMatch(spec);
    if (!match) return;
    const tabs = relatedAuthorizationTabs(await this.browser.tabs(spec.accountId),row.id);
    const deadline = this.clock.monotonic() + 3;
    for (const tab of tabs.reverse()) {
      if (tab.id === row.tab_id || !verificationPage(tab.url,match)) continue;
      await check();
      try {
        await this.browser.openTab(spec.accountId,undefined,tab.id,true);
        if (!await this.hasRestoredLoginMarker(spec.accountId,tab.id,match,deadline,check)) continue;
      } catch (error) {
        if ((error as {code?:string}).code === "BROWSER_TAB_MISSING") continue;
        throw error;
      }
      await check();
      const updated = await this.db.query(`UPDATE browser_authorizations SET tab_id=? WHERE id=? AND tab_id=? AND config=?
        AND status IN ('verified','finishing','applied')`).run(tab.id,row.id,row.tab_id,row.config);
      if (updated.changes) return tab.id;
      return;
    }
  }

  private async captchaAction(input: {
    accountId: string; tabId: string; origin: string; leaseId: string;
    check: () => Promise<void>; vision?: AttemptBrowserVision; action: CaptchaAction;
  }): Promise<{ captcha: CaptchaScan; attachment?: BrowserScreenshot; coordinateSpace?: BrowserScreenshot["coordinateSpace"] }> {
    const { accountId, tabId, origin, check, vision, action } = input;
    if (action.type === "look") {
      if (!vision || !this.browser.visualSource) throw failed("BROWSER_SESSION_UNAVAILABLE", "当前 Operator 没有可用的浏览器截图能力");
      await check();
      const source = await this.browser.visualSource(accountId, tabId, origin, async () => { await check(); return true; });
      const shot = await vision.screenshot(source, undefined, undefined, { captcha: true, region: "captcha" });
      await check();
      if (!shot.captcha?.found) throw failed("BROWSER_ELEMENT_UNAVAILABLE", "当前没有可见验证码");
      return { captcha: shot.captcha, attachment: shot, ...(shot.coordinateSpace ? { coordinateSpace: shot.coordinateSpace } : {}) };
    }
    const lease = await this.browser.claim(accountId, tabId, { kind: "captcha", id: input.leaseId, origins: [origin] });
    try {
      await check();
      const first = await this.browser.perform(accountId, tabId, lease.token, {
        type: "captcha", deep: true, ...(action.type === "scan" ? { settleMs: action.settleMs ?? 700 } : {}),
      });
      let captcha = first.captcha;
      if (!captcha) throw failed("BROWSER_ELEMENT_UNAVAILABLE", "无法读取当前验证码");
      if (action.type === "scan") return { captcha };
      if (!captcha.found) throw failed("BROWSER_ELEMENT_UNAVAILABLE", "当前没有可见验证码");
      const area = captcha.itemBox ?? captcha.box;
      const inside = (x: number, y: number) => Boolean(area && x >= area.x && x <= area.x + area.width
        && y >= area.y && y <= area.y + area.height);
      if (action.type === "clickAt" && !inside(action.x, action.y)) {
        throw failed("BROWSER_INPUT_INVALID", "验证码点击坐标超出验证区域");
      }
      if (action.type === "drag" && (!inside(action.fromX, action.fromY) || !inside(action.toX, action.toY))) {
        throw failed("BROWSER_INPUT_INVALID", "验证码拖拽坐标超出验证区域");
      }
      if (action.type === "clickAt") {
        await this.browser.perform(accountId, tabId, lease.token, { type: "clickAt", x: action.x, y: action.y });
      } else if (action.type === "drag") {
        await this.browser.perform(accountId, tabId, lease.token, {
          type: "drag", fromX: action.fromX, fromY: action.fromY, toX: action.toX, toY: action.toY,
        });
      } else if (action.type === "commit") {
        await this.browser.perform(accountId, tabId, lease.token, { type: "captchaCommit" });
      } else if (action.type === "fill") {
        await this.browser.perform(accountId, tabId, lease.token, {
          type: "captchaFill", text: action.text, ...(action.submit === undefined ? {} : { submit: action.submit }),
        });
      } else {
        await this.browser.perform(accountId, tabId, lease.token, { type: "captchaOpen" });
      }
      await check();
      const after = await this.browser.perform(accountId, tabId, lease.token, { type: "captcha", settleMs: 300, deep: true });
      if (after.captcha) captcha = after.captcha;
      await check();
      return { captcha };
    } finally {
      await this.browser.release(accountId, tabId, lease.token);
    }
  }

  async operatorSession(op: string, args: Record<string, unknown>, caller: Context["caller"], active: () => Promise<boolean>, vision?:AttemptBrowserVision) {
    const unavailable = (reason = "当前 Operator 没有此登录会话的有效授权") => {
      vision?.perception.invalidate(caller.unitRunId, "session", typeof args.sessionId==="string" ? args.sessionId : undefined);
      return failed("BROWSER_SESSION_UNAVAILABLE", reason);
    };
    if (!await active()) throw unavailable();
    const { sql, parameters } = this.sessions(caller);
    if (op === "browser.session.list") {
      const after = args.after ?? "";
      if (typeof after !== "string" || after.length > 96) throw invalid();
      const rows = await this.db.query<SessionRow>(sql + " AND ticket.id>? ORDER BY ticket.id LIMIT 51").all(...parameters, after);
      const items = [];
      for (const row of rows.slice(0, 50)) {
        const spec = JSON.parse(row.config) as LoginSpec;
        const origin = Number(row.manually_confirmed) === 1 ? webBusinessOrigin(spec) : spec.match?.origin;
        if (!origin || !this.browser.hasAccount(spec.accountId)) continue;
        const marker = sessionMarker(row,spec);
        const health = await this.browser.sessionHealth?.(spec.accountId,row.tab_id,origin,marker);
        const lastCheck = this.browser.lastSessionCheck?.(spec.accountId,row.tab_id,row.revision_id);
        items.push({id:row.id, name:spec.name, origin, health, lastCheck, healthRuleConfigured:!!(row.rule_json && marker),
          recoverable: !!restorableEntry(row,spec,origin) && health?.state === "missing"});
      }
      if (!await active()) throw unavailable();
      return { items, nextCursor: rows.length > 50 ? rows[49].id : null };
    }
    const { sessionId } = args;
    if (typeof sessionId !== "string" || !identifier.test(sessionId) || sessionId.length > 96) throw invalid();
    const find = async () => this.db.query<SessionRow>(sql + " AND ticket.id=?").get(...parameters, sessionId);
    const row = await find();
    if (!row) throw unavailable();
    const spec = JSON.parse(row.config) as LoginSpec;
    const manuallyConfirmed = Number(row.manually_confirmed) === 1;
    const origin = manuallyConfirmed ? webBusinessOrigin(spec) : spec.match?.origin;
    if (!origin || !this.browser.hasAccount(spec.accountId)) throw unavailable();

    const { accountId } = spec;
    let tabId = row.tab_id;
    const entry = restorableEntry(row,spec,origin);
    const check = async () => {
      const current = await find();
      if (!await active() || current?.tab_id !== tabId || current.config !== row.config ||
        (this.perception && vision && current.grant_version !== row.grant_version) ||
        Number(current.manually_confirmed) !== Number(row.manually_confirmed) ||
        (entry && !restorableEntry(current,spec,origin))) throw unavailable();
    };
    await check();
    if (op === "browser.session.capabilities" || op === "browser.capabilities") return browserCapabilities(this.browser as ManagedBrowser, "browser.session");
    const observing = op === "browser.session.observe";
    if (observing && args.screenshot === true && args.perception !== undefined)
      throw failed("BROWSER_PERCEPTION_INVALID","截图与画面回读请分开请求");
    const cold = observing && await this.browser.hasLiveAuthorizationTab?.(accountId,tabId) === false;
    let onGrantedOrigin = false;
    let tabMissing = false;
    let loading = false;
    try {
      const tab = await this.browser.openTab(accountId,undefined,tabId,true);
      onGrantedOrigin = new URL(tab.url).origin === origin;
      loading = tab.url === "about:blank";
    } catch (error) {
      if ((error as {code?:string}).code !== "BROWSER_TAB_MISSING") throw error;
      tabMissing = true;
    }
    if (tabMissing && entry && observing) {
      // Only a read can recreate the dedicated original slot. Never replay an action on a fresh document.
      await check();
      await this.browser.openTab(accountId,entry,tabId);
      tabMissing = false;
      loading = true;
    }
    // Chrome can report the saved target URL while the document is still about:blank.
    // Probe the document itself before the first snapshot, without reloading or retrying actions.
    if (observing && ((cold && onGrantedOrigin) || (loading && (cold || entry)))) {
      const deadline = this.clock.monotonic() + 3;
      for (;;) {
        await check();
        const page = await this.browser.observe(accountId,tabId,{origin},{origins:[origin]});
        if (page.matches && new URL(page.url).origin === origin) {
          onGrantedOrigin = true;
          break;
        }
        if (this.clock.monotonic() >= deadline) throw failed("BROWSER_SESSION_LOADING", "原授权页面仍在加载，稍后重试观察。");
        await this.clock.sleep(0.15);
      }
    }
    if (!onGrantedOrigin) {
      // Reveal tab state only to the still-authorized caller. Never switch a manually
      // confirmed grant to an unconfirmed sibling, even on the same site.
      await check();
      if (tabMissing && entry) throw failed("BROWSER_SESSION_OBSERVE_REQUIRED", "请先用原 sessionId 调用 browser.session.observe 恢复并核对页面。");
      if (manuallyConfirmed) throw unavailable(tabMissing
        ? "原授权标签页已关闭或丢失。需要重新确认登录会话。"
        : "原授权标签页已离开获准站点。需要重新确认登录会话。");
      const verified = await this.recoverSessionTab(row,spec,check);
      if (!verified) {
        await check();
        throw unavailable("没有找到能重新验证登录状态的授权标签页。需要重新确认登录会话。");
      }
      tabId = verified;
    }
    await check();
    // Interactive browser controls have no external idempotency key. A local
    // success is not proof of the business outcome if the owning worker dies.
    const trackInteractive = async () => {
      await trackUnitCall(this.db, caller, digest([caller.unitRunId, sessionId, "interactive"]), "interactive");
      await check();
      vision?.perception.action(accountId,tabId);
    };
    if (op === "browser.session.captcha") {
      const action = parseCaptchaAction(args.action);
      if (!action) throw invalid();
      await trackInteractive();
      vision?.perception.action(accountId,tabId,true);
      return this.captchaAction({ accountId, tabId, origin, leaseId: digest([caller.unitRunId, sessionId, "captcha"]), check, vision, action });
    }
    const rawAction = args.action && typeof args.action === "object" && !Array.isArray(args.action)
      ? args.action as Record<string, unknown> : undefined;
    const capability = op === "browser.session.step" && (rawAction?.type === "cdp" || rawAction?.type === "script")
      ? rawAction.type === "cdp" ? "browser.cdp.send" : "browser.script.evaluate"
      : op.startsWith("browser.session.") ? op.replace(/^browser\.session\./, "browser.") : op;
    if (op === "browser.session.step" && (rawAction?.type === "cdp" || rawAction?.type === "script")) {
      args = rawAction.type === "cdp" ? { method: rawAction.method, params: rawAction.params } : rawAction;
    }
    if (browserCapabilityOperations.has(capability)) {
      const lease = await this.browser.claim(accountId, tabId, { id: digest([caller.unitRunId, sessionId, capability]), kind: "agent", origins: [origin] });
      try {
        await trackInteractive();
        const result = await performBrowserCapability(this.browser as ManagedBrowser, accountId, tabId, lease.token, capability, args, {
          origins: [origin], allowBrowserScope: capability.startsWith("browser.target.") || capability.startsWith("browser.permission."),
        });
        await check();
        return result;
      } finally {
        vision?.perception.action(accountId,tabId);
        await this.browser.release(accountId, tabId, lease.token);
      }
    }
    if (op === "browser.session.watch" || op === "browser.session.observe" && args.screenshot === true) {
      if (!vision || !this.browser.visualSource) throw unavailable();
      const source=await this.browser.visualSource(accountId,tabId,origin,async()=>{await check();return true;});
      if (op === "browser.session.watch") return vision.mount(source);
      const shot=await vision.screenshot(source,undefined,undefined,{captcha:true});
      return {attachment:shot, ...(shot.captcha ? {captcha:shot.captcha} : {}), ...(shot.coordinateSpace ? {coordinateSpace:shot.coordinateSpace} : {})};
    }
    if (op === "browser.session.batch") {
      const items = batchItems(args.actions, origin);
      const lease = await this.browser.claim(accountId, tabId, { id: randomUuid(), kind: "script", origins: [origin] });
      try {
        await trackInteractive();
        const batch = await runBatch(items, this.clock, check, action => this.browser.perform(accountId, tabId, lease.token, action));
        return { batch };
      } finally {
        vision?.perception.action(accountId,tabId);
        await this.browser.release(accountId, tabId, lease.token);
      }
    }
    const annotating=op==="browser.session.annotate";
    const action: BrowserAction | undefined = observing || annotating ? { type: "snapshot" } : sessionAction(args.action, origin);
    if (!action) throw invalid();
    const lease = await this.browser.claim(accountId, tabId, { id: digest([caller.unitRunId, sessionId]), kind: "agent", origins: [origin] });
    try {
      if(observing || annotating) {
        if(annotating && spec.projectId!==caller.projectId)throw unavailable();
        return await this.observation(accountId,tabId,lease.token,origin,
          spec.projectId===caller.projectId?caller:{...caller,projectId:undefined},check,args,annotating,"session",sessionId,vision,row.grant_version);
      }
      await trackInteractive();
      const page = await this.browser.perform(accountId, tabId, lease.token, action);
      await check();
      return { page };
    } finally {
      if (!observing && !annotating) vision?.perception.action(accountId,tabId);
      await this.browser.release(accountId, tabId, lease.token);
    }
  }

  async initRecipe(machineId: string, recipe: Recipe | undefined) {
    return recipe && this.promote(machineId, "", 0, recipe);
  }

  async rollback(machineId: string): Promise<string | null> {
    const current = await this.head(machineId);
    if (!current?.parent_id) return null;
    const result = await this.db.query("UPDATE browser_machine_heads SET recipe_id=?,generation=generation+1 WHERE machine_id=? AND generation=?")
      .run(current.parent_id, machineId, current.generation);
    return result.changes ? current.parent_id : null;
  }

  private async head(machineId: string) {
    return this.db.query<RecipeRow & { generation: number }>(`SELECT r.id,r.parent_id,r.recipe,h.generation FROM browser_machine_heads h
      JOIN browser_machine_recipes r ON r.machine_id=h.machine_id AND r.id=h.recipe_id WHERE h.machine_id=?`).get(machineId);
  }

  private async promote(machineId: string, parent: string, generation: number, recipe: Recipe) {
    const id = digest({ parent, recipe });
    await this.db.query(insertOnce(this.db, "browser_machine_recipes", "machine_id,id,parent_id,recipe", "?,?,?,?", "machine_id,id"))
      .run(machineId, id, parent || null, JSON.stringify(recipe));
    if (parent) {
      await this.db.query("UPDATE browser_machine_heads SET recipe_id=?,generation=generation+1 WHERE machine_id=? AND generation=?").run(id, machineId, generation);
    } else {
      await this.db.query(insertOnce(this.db, "browser_machine_heads", "machine_id,recipe_id,generation", "?,?,1", "machine_id")).run(machineId, id);
    }
    return (await this.head(machineId))?.id === id ? id : null;
  }

  async invoke(op: "machine.browser.capabilities", args: Record<string, unknown>, context: Context): Promise<ReturnType<typeof browserCapabilities>>;
  async invoke(op: string, args: Record<string, unknown>, context: Context): Promise<Awaited<ReturnType<BrowserMachineRuntime["run"]>>>;
  async invoke(op: string, args: Record<string, unknown>, context: Context): Promise<unknown> {
    const { machine, caller, requestId } = context;
    const definition = browserMachineDefinition(machine);
    if (!definition || !this.browser.hasAccount(definition.accountId)) throw failed("BROWSER_MACHINE_ACCOUNT_REQUIRED", "网页 Machine 需要可用的浏览器账号");
    const callId = digest({ machine: machine.id, caller: caller.unitRunId, requestId });
    if (!await context.active()) {
      context.vision?.perception.invalidate(caller.unitRunId,"machine",callId);
      throw failed("BROWSER_MACHINE_ACCESS_ENDED", "网页 Machine 授权已失效");
    }
    if (op === "machine.browser.capabilities") return browserCapabilities(this.browser as ManagedBrowser, "machine.browser");
    if (op === "machine.browser.observe" && args.screenshot === true && args.perception !== undefined)
      throw failed("BROWSER_PERCEPTION_INVALID","截图与画面回读请分开请求");
    if (this.running.has(callId)) throw failed("BROWSER_MACHINE_BUSY", "网页 Machine 正在处理这次调用");
    this.running.add(callId);
    try {
      return await this.run(op, args, context, definition, callId);
    } finally {
      this.running.delete(callId);
    }
  }

  private async run(op: string, args: Record<string, unknown>, context: Context, definition: Definition, callId: string) {
    const { machine, caller, active } = context;
    const { accountId, entryUrl } = definition;
    const origin = new URL(entryUrl).origin;
    const rawInput = args.input ?? null;
    const bytes = canonicalBytes(rawInput);
    if (bytes.byteLength > 256 * 1024) throw invalid();
    const inputDigest = digestBytes(bytes);
    const read = () => this.db.query<CallRow>("SELECT revision,digest,state FROM browser_machine_calls WHERE id=?").get(callId);
    let row = await read();
    if (!row && op === "machine.call") {
      const head = await this.head(machine.id);
      const start: CallState = { phase: "running", machineRef: machine.machineRef!, tabId: randomUuid(), recipeId: head?.id ?? "", headGeneration: Number(head?.generation ?? 0), steps: [], entered: false };
      await this.db.query(insertOnce(this.db, "browser_machine_calls", "id,revision,digest,state", "?,1,?,?", "id"))
        .run(callId, inputDigest, JSON.stringify(start));
      row = await read();
    }
    if (!row || row.digest !== inputDigest) throw failed("BROWSER_MACHINE_CALL_CONFLICT", "使用同一个 requestId 时须提供原调用输入");
    let revision = Number(row.revision);
    let state = JSON.parse(row.state) as CallState;
    if (state.machineRef !== machine.machineRef) throw failed("BROWSER_MACHINE_CALL_CONFLICT", "网页 Machine 定义已变更");
    const save = async (next: CallState) => {
      if (!await active()) throw failed("BROWSER_MACHINE_ACCESS_ENDED", "网页 Machine 授权已失效");
      const updated = await this.db.query("UPDATE browser_machine_calls SET state=?,revision=revision+1 WHERE id=? AND revision=?")
        .run(JSON.stringify(next), callId, revision);
      if (!updated.changes) throw failed("BROWSER_MACHINE_BUSY", "网页 Machine 检查点已变更");
      revision++;
      state = next;
    };
    if (state.phase === "completed") {
      context.vision?.perception.invalidate(caller.unitRunId,"machine",callId);
      if (state.candidate) await this.promote(machine.id, state.recipeId, state.headGeneration, state.candidate);
      return { status: "completed" as const, output: state.output! };
    }
    await trackUnitCall(this.db, caller, callId, "browser");
    if (!await active()) throw failed("BROWSER_MACHINE_ACCESS_ENDED", "网页 Machine 授权已失效");
    const getRecipe = async () => {
      if (!state.recipeId) return;
      const revision = await this.db.query<RecipeRow>("SELECT id,parent_id,recipe FROM browser_machine_recipes WHERE machine_id=? AND id=?").get(machine.id, state.recipeId);
      return revision && parseRecipe(JSON.parse(revision.recipe), origin);
    };
    const halted = (reason: string) => ({ status: "needs_agent" as const, reason, tabId: state.tabId, checkpoint: state.steps.length, uncertainStep: Boolean(state.pending) });
    if (op === "machine.call" && state.phase === "needs_agent" && state.reason !== "captcha") return halted(state.reason ?? "page-change");
    if (op !== "machine.call" && state.phase !== "needs_agent") throw invalid();
    await this.browser.openTab(accountId, undefined, state.tabId);
    const callAllowed = async () => {
      if (!await active()) return false;
      const current = await read();
      const call = current && JSON.parse(current.state) as CallState;
      const incarnation = await this.browser.incarnation(accountId, state.tabId).catch(() => undefined);
      return call?.phase === "needs_agent" && call.tabId === state.tabId && call.machineRef === machine.machineRef
        && (state.tabIncarnation === undefined || incarnation === state.tabIncarnation);
    };
    if (op === "machine.browser.captcha") {
      const action = parseCaptchaAction(args.action);
      if (!action) throw invalid();
      context.vision?.perception.action(accountId,state.tabId,true);
      const result = await this.captchaAction({
        accountId, tabId: state.tabId, origin, leaseId: digest([caller.unitRunId, callId, "captcha"]),
        check: async () => { if (!await callAllowed()) throw failed("BROWSER_MACHINE_BUSY", "网页 Machine 检查点已变更"); },
        vision: context.vision, action,
      });
      return { ...halted(state.reason ?? "page-change"), ...result };
    }
    if (op === "machine.browser.watch" || op === "machine.browser.observe" && args.screenshot === true) {
      if (!context.vision || !this.browser.visualSource) throw invalid();
      const allowed=callAllowed;
      const source=await this.browser.visualSource(accountId,state.tabId,origin,allowed);
      if (op === "machine.browser.watch") return {...halted(state.reason ?? "page-change"), ...await context.vision.mount(source)};
      const shot=await context.vision.screenshot(source,undefined,undefined,{captcha:true});
      return {...halted(state.reason ?? "page-change"), attachment:shot,
        ...(shot.captcha ? {captcha:shot.captcha} : {}), ...(shot.coordinateSpace ? {coordinateSpace:shot.coordinateSpace} : {})};
    }
    const lease = await this.browser.claim(accountId, state.tabId, { kind: op === "machine.call" ? "script" : "agent", id: `${caller.unitRunId}:${callId}`, origins: [origin] });
    const capability = op.startsWith("machine.browser.") ? op.replace(/^machine\.browser\./, "browser.") : op;
    if (browserCapabilityOperations.has(capability)) {
      try {
        if (!await callAllowed()) throw failed("BROWSER_MACHINE_BUSY", "网页 Machine 检查点已变更");
        context.vision?.perception.action(accountId,state.tabId);
        const result = await performBrowserCapability(this.browser as ManagedBrowser, accountId, state.tabId, lease.token, capability, args, {
          origins: [origin], allowBrowserScope: capability.startsWith("browser.target.") || capability.startsWith("browser.permission."),
        });
        if (!await callAllowed()) throw failed("BROWSER_MACHINE_BUSY", "网页 Machine 检查点已变更");
        return { ...halted(state.reason ?? "page-change"), result };
      } finally {
        context.vision?.perception.action(accountId,state.tabId);
        await this.browser.release(accountId, state.tabId, lease.token);
      }
    }
    const perform = async (action: BrowserAction) => {
      if (!await active()) throw failed("BROWSER_MACHINE_ACCESS_ENDED", "网页 Machine 授权已失效");
      const interactive = action.type!=="snapshot" && action.type!=="waitFor" && action.type!=="captcha";
      if (interactive) context.vision?.perception.action(accountId,state.tabId);
      let result: BrowserActionResult;
      try {
        result = await this.browser.perform(accountId, state.tabId, lease.token, action);
      } finally {
        if (interactive) context.vision?.perception.action(accountId,state.tabId);
      }
      if (action.type === "navigate") {
        const deadline = this.clock.monotonic() + 4;
        while (this.clock.monotonic() < deadline) {
          try {
            const ready = await this.browser.observe(accountId, state.tabId, { origin }, { origins: [origin] });
            if (ready.matches) return result;
          } catch (error) {
            if (!(error instanceof FactoryError) || !["BROWSER_ACTION_FAILED", "BROWSER_ORIGIN_NOT_GRANTED"].includes(error.code)) throw error;
            await this.browser.observe(accountId, state.tabId, undefined, { origins: [origin] });
          }
          await this.clock.sleep(0.1);
        }
        throw failed("BROWSER_MACHINE_PAGE_NOT_READY", "网页尚未加载到已授权站点");
      }
      return result;
    };
    const findCaptcha = async (): Promise<CaptchaScan | undefined> => {
      const result = await perform({ type: "captcha", settleMs: 0, deep: false });
      return result.captcha?.found === true ? result.captcha : undefined;
    };
    const captchaError = (captcha: CaptchaScan) => new FactoryError("BROWSER_HUMAN_VERIFICATION_REQUIRED", "站点需要账号持有人在浏览器完成验证", { captcha });
    const pauseForCaptcha = async (captcha: CaptchaScan) => {
      await save({ ...state, phase: "needs_agent", reason: "captcha", captcha });
      return { ...halted("captcha"), captcha };
    };
    const matches = async (verify: BrowserCondition) => {
      if (!await active()) throw failed("BROWSER_MACHINE_ACCESS_ENDED", "网页 Machine 授权已失效");
      return (await this.browser.observe(accountId, state.tabId, verify, { origins: [origin] })).matches === true;
    };
    const waitForResult = async (verify: BrowserCondition) => {
      const deadline = this.clock.monotonic() + 4;
      let lastScan = this.clock.monotonic();
      do {
        try {
          if (await matches(verify)) return true;
        } catch (error) {
          if (!await active() || !(error instanceof FactoryError) || error.code !== "BROWSER_ACTION_FAILED") throw error;
        }
        if (this.clock.monotonic() - lastScan >= 1) {
          lastScan = this.clock.monotonic();
          const captcha = await findCaptcha();
          if (captcha) throw new CaptchaHalt(captcha);
        }
        await this.clock.sleep(0.125);
      } while (this.clock.monotonic() < deadline);
      const captcha = await findCaptcha();
      if (captcha) throw new CaptchaHalt(captcha);
      return false;
    };
    const finish = async (verify: BrowserCondition, candidate?: Recipe) => {
      const captcha = await findCaptcha();
      if (captcha) throw new CaptchaHalt(captcha);
      if (!await waitForResult(verify)) throw failed("BROWSER_MACHINE_RECEIPT_MISSING", "网页尚未显示预期结果");
      const recipeId = candidate ? digest({ parent: state.recipeId, recipe: candidate }) : state.recipeId;
      const output = { verified: true as const, recipeId, tabId: state.tabId };
      await save({ ...state, phase: "completed", output, candidate });
      context.vision?.perception.invalidate(caller.unitRunId,"machine",callId);
      const promoted = candidate ? await this.promote(machine.id, state.recipeId, state.headGeneration, candidate) === recipeId : undefined;
      return { status: "completed" as const, output, ...(candidate && { promoted }) };
    };
    const step = async (value: Step) => {
      const action = actionFor(value, rawInput);
      if (state.steps.length >= 60) throw invalid();
      if (value.type === "click" || value.type === "press") {
        if (state.pending) throw failed("BROWSER_MACHINE_RECEIPT_REQUIRED", "上一操作结果尚未确认，请先核验业务回执");
        if (value.selector) await perform({ type: "waitFor", selector: value.selector, timeoutMs: 1500 });
        if (value.receipt && await matches(value.receipt)) throw failed("BROWSER_MACHINE_RECEIPT_EXISTS", "操作前已存在同一回执");
        await save({ ...state, pending: value });
        let result: BrowserActionResult;
        try {
          result = await perform(action);
        } catch (error) {
          if (error instanceof FactoryError && error.code === "BROWSER_HUMAN_VERIFICATION_REQUIRED"
            && error.detail.preDispatch === true) {
            await save({ ...state, pending: undefined });
            const captcha = error.detail.captcha as CaptchaScan | undefined;
            const found = captcha?.found ? captcha : await findCaptcha();
            if (found) throw new CaptchaHalt(found);
          }
          throw error;
        }
        if (value.receipt && !await waitForResult(value.receipt)) throw failed("BROWSER_MACHINE_RECEIPT_MISSING", "网页尚未显示预期回执");
        await save({ ...state, pending: undefined, steps: [...state.steps, value] });
        return result;
      }
      const result = await perform(action);
      await save({ ...state, steps: [...state.steps, value] });
      return result;
    };
    try {
      const tabIncarnation = await this.browser.incarnation(accountId, state.tabId);
      if (tabIncarnation !== state.tabIncarnation) {
        if (op === "machine.call" && state.tabIncarnation && (state.steps.length || state.pending)) {
          await save({ ...state, tabIncarnation, entered: false, phase: "needs_agent", reason: "tab-restarted" });
          return halted("tab-restarted");
        }
        await save({ ...state, tabIncarnation, entered: false });
      }
      if (op === "machine.browser.batch") {
        if (state.pending) throw failed("BROWSER_MACHINE_RECEIPT_REQUIRED", "上一操作结果尚未确认，请先核验业务回执");
        const items = batchItems(args.actions, origin, { input: rawInput, available: 60 - state.steps.length });
        const batch = await runBatch(items, this.clock, async () => {
          if (!await callAllowed()) throw failed("BROWSER_MACHINE_BUSY", "网页 Machine 检查点已变更");
        }, perform, step);
        return { ...halted(state.reason ?? "page-change"), batch };
      }
      if (op === "machine.browser.observe" || op==="machine.browser.annotate") {
        // Rebinding an account or a cross-system Machine rotates the
        // workspace even if the tab and the request ID are unchanged.
        const grants = async () => {
          const rows = await this.db.query<{unit_id:string;binding_name:string;updated_at:string}>(
            `SELECT unit_id,binding_name,updated_at FROM business_resource_grants
             WHERE revoked_at IS NULL AND ((unit_id=? AND kind='browser_account' AND resource_id=?)
               OR (unit_id=? AND kind='machine' AND resource_id=?))
             ORDER BY unit_id,binding_name`).all(machine.id,accountId,caller.unitId,machine.id);
          return digest(rows);
        };
        const version = this.perception && context.vision && op==="machine.browser.observe" ? await grants() : undefined;
        const result=await this.observation(accountId,state.tabId,lease.token,origin,caller,async()=>{
          if(!await callAllowed() || (version && version!==await grants())) {
            context.vision?.perception.invalidate(caller.unitRunId,"machine",callId);
            throw failed("BROWSER_MACHINE_BUSY","网页 Machine 检查点已变更");
          }
        },args,op==="machine.browser.annotate","machine",callId,context.vision,version);
        const captcha="page" in result ? result.page?.captcha : undefined;
        return { ...halted(state.reason ?? "page-change"), ...result, ...(captcha ? {captcha} : {}) };
      }
      if (op === "machine.browser.step") {
        const next = parseStep(args.step, origin);
        if (!next) throw invalid();
        return { status: "needs_agent" as const, page: await step(next), checkpoint: state.steps.length, tabId: state.tabId };
      }
      if (op === "machine.browser.repair") {
        const verify = condition(args.verify, origin);
        if (!verify) throw invalid();
        if (state.pending) {
          const receipt = "receipt" in state.pending && state.pending.receipt;
          if (!receipt || !await waitForResult(receipt)) throw failed("BROWSER_MACHINE_RECEIPT_REQUIRED", "无法从当前页面确认先前操作结果");
          await save({ ...state, pending: undefined, steps: [...state.steps, state.pending] });
        }
        const candidate = parseRecipe({ steps: state.steps, verify }, origin);
        if (!candidate) throw invalid();
        return await finish(verify, candidate);
      }
      if (op !== "machine.call") throw invalid();
      if (state.phase === "needs_agent") {
        const captcha = await findCaptcha();
        if (captcha) return await pauseForCaptcha(captcha);
        await save({ ...state, phase: "running", reason: undefined, captcha: undefined });
      }
      if (!state.entered && !state.steps.length && !state.pending) {
        await perform({ type: "navigate", url: entryUrl });
        await save({ ...state, entered: true });
      }
      const recipe = await getRecipe();
      if (!recipe) {
        await save({ ...state, phase: "needs_agent", reason: "no-recipe" });
        return halted("no-recipe");
      }
      if (state.pending) {
        const receipt = "receipt" in state.pending && state.pending.receipt;
        if (!receipt || !await waitForResult(receipt)) throw failed("BROWSER_MACHINE_RECEIPT_REQUIRED", "无法从当前页面确认先前操作结果");
        await save({ ...state, pending: undefined, steps: [...state.steps, state.pending] });
      }
      for (const remaining of recipe.steps.slice(state.steps.length)) {
        const captcha = await findCaptcha();
        if (captcha) return await pauseForCaptcha(captcha);
        await step(remaining);
      }
      return await finish(recipe.verify);
    } catch (error) {
      if (error instanceof CaptchaHalt) {
        if (op !== "machine.call") throw captchaError(error.captcha);
        if (!await active()) throw error;
        return await pauseForCaptcha(error.captcha);
      }
      if (error instanceof FactoryError && error.code === "BROWSER_HUMAN_VERIFICATION_REQUIRED" && op === "machine.call") {
        const captcha = error.detail.captcha as CaptchaScan | undefined;
        const found = captcha?.found ? captcha : await findCaptcha().catch(() => undefined);
        if (found) return await pauseForCaptcha(found);
      }
      if (op !== "machine.call" || !await active()) throw error;
      const reason = error instanceof FactoryError ? error.code : "page-change";
      await save({ ...state, phase: "needs_agent", reason });
      return halted(reason);
    } finally {
      this.browser.release(accountId, state.tabId, lease.token);
    }
  }
}
