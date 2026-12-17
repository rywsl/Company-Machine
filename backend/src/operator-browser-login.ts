import { loginSpec, webDeadline } from "./browser-authorization";
import type { OperatorSignalInput } from "./db";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, randomUuid } from "./legacy/foundation";
import type { BusinessUnit, UnitRun } from "./models";
import { productionId } from "./production-arguments";

export const operatorLoginOperation = "browser.authorization.request";
export type OperatorLogin = { name: string; entry: string; purpose: string; machineId?: string };

function invalid(field: string): never {
  throw new FactoryError("OPERATOR_SIGNAL_INVALID",
    `browser.authorization.request 参数 ${field} 无效。请提供资源标识 name、无查询参数的 HTTPS 登录页 entry 和用途 purpose。账号与工位由平台确定。`, { field });
}

/** An Operator can request a fresh login, never choose another user's browser profile or its login proof. */
export function operatorLoginArguments(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args)) invalid("browserAuthorization");
  const data = args as Record<string, unknown>;
  if (Object.keys(data).some(k => !["name","entry","purpose","machineId","requestId","reauthorize"].includes(k))) invalid("fields");
  const { name, machineId, purpose, requestId, reauthorize } = data;
  if (!productionId(name) || name.length > 96) invalid("name");
  if (machineId !== undefined && (!productionId(machineId) || machineId.length > 191 || machineId === name)) invalid("machineId");
  if (reauthorize !== undefined && typeof reauthorize !== "boolean") invalid("reauthorize");
  if (requestId !== undefined && !productionId(requestId)) invalid("requestId");
  if (typeof purpose !== "string" || !purpose.trim() || purpose.length > 500 || /[\u0000-\u001f]/.test(purpose)) invalid("purpose");
  let entry: string;
  try {
    entry = loginSpec({ name, projectId: "pending", accountId: "pending", signalId: "pending",
      mode: "web", entry: data.entry }, "").entry;
  } catch { invalid("entry"); }
  if (entry.includes("?") || entry.includes("#")) invalid("entry");
  return { name, entry, purpose: purpose.trim(), machineId, requestId, reauthorize };
}

export function operatorLoginSignal(unit: BusinessUnit, run: UnitRun, args: unknown): OperatorSignalInput {
  if (!unit.projectId || unit.id !== run.unitId || unit.kind !== "operator") invalid("projectId");
  const {name, entry, purpose, machineId, requestId, reauthorize} = operatorLoginArguments(args);
  const browserAuthorization = { name, entry, purpose, ...(machineId && { machineId }) };
  const origin = new URL(entry).origin;
  return {
    runId: run.runId, unitRunId: run.id, unitId: unit.id, projectId: unit.projectId, businessSystemId: unit.businessSystemId,
    kind: "resource_request", source: "resource_dispatch", requiresAction: true, severity: "blocking",
    requiredResource: name, refs: machineId ? [name, machineId] : [name], requestedAction: operatorLoginOperation,
    summary: `需要登录 ${origin} · ${purpose.trim()}`,
    detail: machineId ? `浏览器授权卡由平台处理。请核实 Machine ${machineId} 已发布，使用 business.resource.resolve 绑定 kind=machine，name 和 resourceId 均为该 Machine ID。` : purpose.trim(),
    dedupeKey: digestBytes(canonicalBytes([run.id, run.attempt, operatorLoginOperation, requestId ?? null, name, entry, machineId ?? null, !!reauthorize])),
    browserAuthorization,
  };
}

// The platform-generated signal ID also identifies the ticket. This lets cancellation fence
// the card in the same transaction without parsing JSON or depending on the browser process.
export function operatorLoginTicket(signal: { id: string; projectId?: string; businessSystemId: string }, login: OperatorLogin) {
  const accountId = "web-" + randomUuid();
  const spec = loginSpec({ mode: "web", entry: login.entry, name: login.name,
    accountId, signalId: signal.id, projectId: signal.projectId }, "");
  const card = { kind: "browser_authorization" as const, title: "浏览器授权",
    summary: new URL(spec.entry).origin, detail: login.purpose,
    sourceRef: signal.id, projectId: spec.projectId, businessSystemId: signal.businessSystemId,
    idempotencyKey: "browser-auth:" + signal.id, expiresAt: null,
    payload: { authorizationId: signal.id, accountId, name: login.name }, answerSchema: {} };
  return { card, sql: `INSERT INTO browser_authorizations(id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
    VALUES (?,'created',?,'',?,0,5,'')`, params: [signal.id, JSON.stringify(spec), webDeadline] as const };
}
