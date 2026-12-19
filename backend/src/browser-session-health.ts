import type { LoginSpec } from "./browser-authorization";
import type { BrowserCondition, ManagedBrowser } from "./managed-browser";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { broadLoginMarker, webBusinessOrigin, webVerificationMatch } from "./browser-verification";
import { randomUuid } from "./legacy/foundation";

// The condition is a diagnostic only. Changing it must not modify login proofs, grants or verification policy.
export const browserHealthSchema = `CREATE TABLE IF NOT EXISTS browser_session_health_rules (
  authorization_id VARCHAR(96) PRIMARY KEY, revision_id VARCHAR(36) NOT NULL, rule_json TEXT NOT NULL
);`;

export type HealthRuleRow = { rule_json: string | null; revision_id: string | null };
type Database = StateDatabase | AsyncStateDatabase;
type HealthScope = { inboxId: string; projectId: string; systemId: string };
export const browserHealthTurns = new WeakMap<Request, HealthScope>();

// Only visible DOM conditions are supported. No script, regex, arbitrary navigation or access to form values.
function supportedSelector(selector: string) {
  // Match a restricted CSS grammar. An attribute substring operator is not a universal selector.
  const atom = /^(?:[#.][\w-]+|\[(?:href|id|class|name|role|title|alt|data-[\w-]+|aria-[\w-]+)(?:\s*[*^$~|]?=\s*(?:"[^"\\]+"|'[^'\\]+'|[\w-]+))?\])/i;
  let rest = selector.trim();
  if (broadLoginMarker.test(rest)) return false;
  while (rest) {
    const tag = /^[A-Za-z][\w-]*/.exec(rest)?.[0];
    if (tag && /^(input|textarea|select|option|script|style|iframe)$/i.test(tag)) return false;
    if (tag) rest = rest.slice(tag.length);
    let token = atom.exec(rest)?.[0];
    if (!tag && !token) return false;
    while (token) {
      rest = rest.slice(token.length);
      token = atom.exec(rest)?.[0];
    }
    if (!rest) return true;
    const separator = /^(?:\s*>\s*|\s+)/.exec(rest)?.[0];
    if (!separator) return false;
    rest = rest.slice(separator.length);
  }
  return false;
}

function condition(input: Record<string, unknown>, origin: string): BrowserCondition | undefined {
  const { pathPrefix,selector,text,exactText } = input;
  const field = (v:unknown): v is string => typeof v === "string" && v.length <= 512 && !!v.trim() && !/[\x00-\x1f]/.test(v);
  if (input.origin !== origin || !field(pathPrefix) || !pathPrefix.startsWith("/") || pathPrefix.startsWith("//") ||
      /[?#\\]/.test(pathPrefix) || new URL(origin + pathPrefix).pathname !== pathPrefix ||
      !field(selector) || !supportedSelector(selector) ||
      (text !== undefined && !field(text)) || (exactText !== undefined && (typeof exactText !== "boolean" || text === undefined))) return;
  return {origin,pathPrefix,selector:selector.trim(),...(text !== undefined && {text:text.trim(),exactText:exactText === true})};
}

export function sessionMarker(row: HealthRuleRow, spec: LoginSpec): BrowserCondition | undefined {
  if (!row.rule_json) return webVerificationMatch(spec);
  const origin = webBusinessOrigin(spec);
  try {
    return origin ? condition(JSON.parse(row.rule_json),origin) : undefined;
  } catch {
    // A corrupt or unsupported saved condition cannot supply evidence or interrupt other sessions.
    return undefined;
  }
}

// Use the same live project, unit, grant and resolution for reads, conditional writes and background probes.
export function healthScopeSql(db: Database) {
  const field = (key: string) => db.dialect === "postgres" ? "(t.config::jsonb ->> '" + key + "')"
    : db.dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(t.config,'$." + key + "'))" : "json_extract(t.config,'$." + key + "')";
  return `FROM browser_authorizations t
    JOIN operator_foreman_signals s ON s.id=${field("signalId")} AND s.project_id=${field("projectId")}
    JOIN projects p ON p.id=s.project_id AND p.business_system_id=s.business_system_id
    JOIN business_units u ON u.id=s.unit_id AND u.project_id=p.id AND u.business_system_id=p.business_system_id
      AND u.kind='operator' AND u.status<>'archived'
    JOIN business_resource_grants g ON g.unit_id=u.id AND g.binding_name=${field("name")}
      AND g.resource_id=${field("accountId")} AND g.kind='browser_account' AND g.revoked_at IS NULL
    JOIN business_resource_resolutions r ON r.signal_id=s.id AND r.name=g.binding_name AND r.kind=g.kind AND r.resource_id=g.resource_id
      AND t.status='applied' AND t.tab_id<>'' AND s.status='resolved' AND ${field("mode")}='web'`;
}

export async function listBrowserHealthTargets(db: Database, chrome: ManagedBrowser, projectId:string, systemId:string,
  after:string, name?:string) {
  const rows = await db.query<HealthRuleRow & {id:string;unit_id:string;config:string;tab_id:string}>(`
    SELECT t.id,t.config,t.tab_id,u.id AS unit_id,h.rule_json,h.revision_id ${healthScopeSql(db)}
    LEFT JOIN browser_session_health_rules h ON h.authorization_id=t.id
    WHERE p.id=? AND p.business_system_id=? AND t.id>? ${name ? "AND g.binding_name=?" : ""}
    ORDER BY t.id LIMIT 51`).all(projectId,systemId,after,...(name ? [name] : []));
  const items = rows.slice(0,50).flatMap(row => {
    const spec = JSON.parse(row.config) as LoginSpec;
    const origin = webBusinessOrigin(spec);
    if (!origin || !chrome.hasAccount(spec.accountId)) return [];
    const lastCheck = chrome.lastSessionCheck(spec.accountId,row.tab_id,row.revision_id);
    return [{authorizationId:row.id,unitId:row.unit_id,name:spec.name,origin,
      healthRuleConfigured:!!(row.rule_json && sessionMarker(row,spec)),lastCheck}];
  });
  return {items,nextCursor:rows.length > 50 ? rows[49].id : null};
}

export async function browserHealthOperation(db: Database, chrome: ManagedBrowser, id: string, projectId: string,
  systemId: string, input: Record<string,unknown>) {
  const {operation} = input;
  const keys = operation === "set" ? ["projectId","operation","origin","pathPrefix","selector","text","exactText"] : ["projectId","operation"];
  if (input.projectId !== projectId || (operation !== "get" && operation !== "set" && operation !== "clear")
    || Object.keys(input).some(k=>!keys.includes(k))) return "invalid";
  const scope = healthScopeSql(db);
  const where = " WHERE t.id=? AND p.id=? AND p.business_system_id=?";
  const args = [id,projectId,systemId];
  const read = () => db.query<HealthRuleRow & {config:string; tab_id:string}>(`SELECT t.config,t.tab_id,h.rule_json,h.revision_id
    ${scope} LEFT JOIN browser_session_health_rules h ON h.authorization_id=t.id ${where}`).get(...args);
  let row = await read();
  if (!row) return "denied";
  const spec = JSON.parse(row.config) as LoginSpec;
  const origin = webBusinessOrigin(spec);
  if (!origin || !chrome.hasAccount(spec.accountId)) return "denied";
  const guard = scope + where + " AND t.tab_id=? AND t.config=?";
  const binding = [...args,row.tab_id,row.config];
  if (operation === "set") {
    const rule = condition(input,origin);
    if (!rule) return "invalid";
    const conflict = db.dialect === "mysql"
      ? "ON DUPLICATE KEY UPDATE rule_json=VALUES(rule_json),revision_id=VALUES(revision_id)"
      : "ON CONFLICT(authorization_id) DO UPDATE SET rule_json=excluded.rule_json,revision_id=excluded.revision_id";
    await db.query(`INSERT INTO browser_session_health_rules(authorization_id,revision_id,rule_json)
      SELECT t.id,?,? ${guard} ${conflict}`).run(randomUuid(),JSON.stringify(rule),...binding);
  } else if (operation === "clear") {
    await db.query(`DELETE FROM browser_session_health_rules WHERE authorization_id=? AND EXISTS (SELECT 1 ${guard})`).run(id,...binding);
  }
  if (operation !== "get") {
    const updated = await read();
    if (!updated || updated.config !== row.config || updated.tab_id !== row.tab_id) return "denied";
    row = updated;
  }
  const marker = sessionMarker(row,spec);
  const health = await chrome.sessionHealth(spec.accountId,row.tab_id,origin,marker);
  const lastCheck = chrome.lastSessionCheck(spec.accountId,row.tab_id,row.revision_id);
  const current = await read();
  if (!current || current.config !== row.config || current.tab_id !== row.tab_id || current.revision_id !== row.revision_id) return "denied";
  return {configured:!!(row.rule_json && marker),health,lastCheck};
}
