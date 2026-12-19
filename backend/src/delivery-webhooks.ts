import { createHmac, timingSafeEqual } from "node:crypto";
import type { Event } from "./models";
import type { EventBus } from "./event-bus";
import type { SqliteStore } from "./db";
import type { SecretProvider } from "./providers";
import type { AsyncBusinessStore } from "./async-db";
import { CommandLedger, dbNow, fingerprint, lockResources, lockSuffix, rejectManagement } from "./management-command";
import type { AsyncStateDatabase } from "./state-database";
import { SystemClock, type Clock } from "./legacy/foundation";

type LedgerSource=()=>Promise<CommandLedger>;
class DeliveryUncertain extends Error {}

// The delivery outbox is committed with the event. Fence the physical HTTP request separately.
// A crash after a successful remote write must never cause the lease sweeper to issue it again.
export async function sendWebhook(ledgerSource:LedgerSource|undefined,request:typeof fetch,subscription:DeliveryWebhookSubscription,
  id:string,token:string,init:RequestInit) {
  if(!ledgerSource)return request(subscription.targetUrl,init);
  const ledger=await ledgerSource();
  const target="delivery:"+id;
  const spec={kind:"webhook",target,payload:{body:fingerprint(init.body),url:fingerprint(subscription.targetUrl),subscription:subscription.id}};
  const authorize=async(db:AsyncStateDatabase)=>{
    await lockResources(db,[target]);
    const row=await db.query(`SELECT d.claim_token,d.claim_until,w.target_url,w.secret_ref,w.auth_kind FROM deliveries d
      JOIN delivery_webhooks w ON d.subscription_id=w.id WHERE d.id=? AND w.id=? AND d.status='delivering' AND w.enabled=1${lockSuffix(db)}`)
      .get(id,subscription.id);
    if(!row||row.claim_token!==token||!(Date.parse(row.claim_until)>await dbNow(db))||row.target_url!==subscription.targetUrl||row.secret_ref!==subscription.secretRef||row.auth_kind!==subscription.authKind)
      rejectManagement("MANAGEMENT_WEBHOOK_REVOKED");
    init.signal?.throwIfAborted();
  };
  const {result}=await ledger.run({requestId:token,scope:target,operation:"delivery.dispatch",actor:"delivery",input:spec.payload},async ctx=>{
    const prior=await ctx.db.query(`SELECT state,spec_hash FROM management_effects WHERE operation='webhook' AND target_id=? AND state IN ('confirmed','uncertain','dispatching')${lockSuffix(ctx.db)}`).all(target);
    if(prior.some(item=>item.state==="confirmed"&&item.spec_hash===fingerprint(spec.payload)))return {result:{id:"",confirmed:true}};
    if(prior.length)throw new DeliveryUncertain();
    return {result:{id:await ctx.effect(spec),confirmed:false}};
  },authorize);
  if(result.confirmed)return new Response(null,{status:204});
  const claim=await ledger.claimEffect(result.id,spec,authorize,(subscription.timeoutSeconds+30)*1000);
  let response:Response;
  try {
    response=await request(subscription.targetUrl,{...init,redirect:"error"});
  }catch {
    await ledger.finishEffect(claim,"uncertain").catch(()=>undefined);
    throw new DeliveryUncertain();
  }
  try {
    await ledger.finishEffect(claim,response.ok?"confirmed":"failed","http:"+response.status);
  } catch {
    // Retain the dispatching record. Expiry enters reconciliation, never a fresh send.
    throw new DeliveryUncertain();
  }
  return response;
}

export type DeliveryAuthKind = "hmac-sha256" | "bearer";
export type DeliveryStatus = "queued" | "delivering" | "delivered" | "failed" | "cancelled";
export const DELIVERY_EVENT_TYPES = [
  "run.created", "run.started", "run.completed", "run.failed", "artifact.created", "material.created",
  "conversion.completed", "delivery.completed", "delivery.failed", "improvement.created",
  "human-action.created", "human-action.resolved", "foreman.failed", "constitution.applied",
] as const;
export type DeliveryEventType = typeof DELIVERY_EVENT_TYPES[number];

export interface DeliveryWebhookSubscription {
  id: string;
  businessSystemId: string;
  projectId?: string;
  targetUrl: string;
  eventTypes: DeliveryEventType[];
  secretRef: string;
  authKind: DeliveryAuthKind;
  enabled: boolean;
  maxAttempts: number;
  backoffSeconds: number;
  timeoutSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryRecord {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  responseStatus?: number;
  responseSummary?: string;
  createdAt: string;
  updatedAt: string;
}

type DbRow = Record<string, any>;
const json = (value: unknown) => JSON.stringify(value ?? {});
const parse = (value: unknown): any => { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return {}; } };
const safeUrl = (value: string) => { try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:"; } catch { return false; } };
const allowed = new Set<string>(DELIVERY_EVENT_TYPES);
const isReceipt = (type: string) => type === "delivery.completed" || type === "delivery.failed";

// Persist the direct cause with the audit event. It remains available when an
// async worker replays the log or a receiver retries a receipt after restart.
function settlementData(record: DeliveryRecord, subscription: DeliveryWebhookSubscription) {
  return {
    delivery_id: record.id, event_id: record.eventId, source_event_type: record.eventType,
    business_system_id: subscription.businessSystemId, project_id: subscription.projectId ?? record.payload.project_id,
    run_id: record.payload.run_id,
  };
}

function receiptFields(type: string, data: Record<string, unknown>) {
  if (!isReceipt(type)) return {};
  const cause = data.source_event_type;
  if (typeof cause !== "string" || !allowed.has(cause) || isReceipt(cause)
    || typeof data.delivery_id !== "string" || typeof data.event_id !== "string") return undefined;
  return { source_delivery_id: data.delivery_id, source_event_id: data.event_id, source_event_type: cause };
}
const redact = (value: string) => value.replace(/(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");

function deliverySummary(item: DeliveryRecord, row: DbRow) {
  const { payload, ...record } = item;
  const refs = (key: string) => Array.isArray(payload[key]) ? payload[key].filter((value): value is string => typeof value === "string") : [];
  return {
    ...record,
    targetUrl: row.webhook_url as string,
    projectId: typeof payload.project_id === "string" ? payload.project_id : row.webhook_project as string | null ?? undefined,
    runId: typeof payload.run_id === "string" ? payload.run_id : undefined,
    artifactRefs: refs("artifact_refs"), materialRefs: refs("material_refs"), fileRefs: refs("file_refs"),
  };
}

export class DeliveryWebhookManager {
  private readonly unsubscribe: () => void;
  private readonly inFlight = new Map<string, AbortController>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;
  private readonly clock: Clock;
  constructor(
    private readonly store: SqliteStore,
    private readonly events: EventBus,
    private readonly secrets: SecretProvider,
    private readonly fetcher: typeof fetch = fetch,
    clock: Clock = new SystemClock(),
    private readonly ledger?:LedgerSource,
  ) {
    this.clock = clock;
    this.ensureSchema();
    const prepared = new WeakMap<Event, string[]>();
    const removeWriter = store.onDeliveryTransition(event => {
      // State, event and delivery rows commit together. A synchronous outer
      // transaction may still roll back, so do not call listeners or HTTP yet.
      prepared.set(event, this.enqueueEvent(event));
      // These callers already notify listeners after their transactions commit.
      if (event.type === "business-run.created" || event.type === "foreman.runtime.blocked") return;
      queueMicrotask(() => {
        if (!this.closed && store.hasCommittedEvent(event)) events.notifyCommitted(event);
      });
    });
    const removeListener = events.subscribe(event => {
      for (const id of prepared.get(event) ?? this.enqueueEvent(event)) {
        const row = this.store.getDelivery(id);
        if (row) this.schedule(row);
      }
    });
    this.unsubscribe = () => { removeWriter(); removeListener(); };
    for (const row of this.store.listRecoverableDeliveries()) this.schedule(row);
  }

  close(): void {
    this.closed = true;
    this.unsubscribe();
    for (const controller of this.inFlight.values()) controller.abort();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private schedule(row: DbRow): void {
    if (this.closed || !["queued", "delivering"].includes(row.status)) return;
    const due = row.status === "delivering" ? row.claim_until : row.next_attempt_at;
    const delay = due ? Date.parse(due) - this.clock.now().getTime() : 0;
    this.clearTimer(row.id);
    if (!(delay > 0)) { void this.deliver(this.delivery(row)); return; }
    const timer = setTimeout(() => {
      this.timers.delete(row.id);
      const current = !this.closed && this.store.getDelivery(row.id);
      if (current) this.schedule(current);
    }, Math.min(delay, 2_147_483_647));
    (timer as unknown as { unref?: () => void }).unref?.();
    this.timers.set(row.id, timer);
  }

  private clearTimer(id: string) {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  private ensureSchema(): void {
    this.store.ensureDeliverySchema();
  }

  create(input: {
    businessSystemId: string; projectId?: string; targetUrl: string; eventTypes: string[];
    secretRef: string; authKind?: DeliveryAuthKind; enabled?: boolean; maxAttempts?: number;
    backoffSeconds?: number; timeoutSeconds?: number;
  }): DeliveryWebhookSubscription {
    if (!safeUrl(input.targetUrl)) throw new Error("target_url must be an HTTP(S) URL");
    const eventTypes = [...new Set(input.eventTypes)].filter((item): item is DeliveryEventType => allowed.has(item));
    if (!eventTypes.length) throw new Error("event_types must contain a supported event");
    if (!input.secretRef || input.secretRef.length > 512) throw new Error("secret_ref is required");
    const authKind = input.authKind ?? "hmac-sha256";
    if (authKind !== "hmac-sha256" && authKind !== "bearer") throw new Error("auth_kind is invalid");
    const now = this.store.timestamp();
    const value: DeliveryWebhookSubscription = {
      id: this.store.uuid(), businessSystemId: input.businessSystemId, projectId: input.projectId,
      targetUrl: input.targetUrl, eventTypes, secretRef: input.secretRef, authKind,
      enabled: input.enabled !== false, maxAttempts: Math.max(1, Math.min(20, Math.trunc(input.maxAttempts ?? 5))),
      backoffSeconds: Math.max(1, Math.min(86400, Math.trunc(input.backoffSeconds ?? 30))),
      timeoutSeconds: Math.max(1, Math.min(300, Math.trunc(input.timeoutSeconds ?? 15))), createdAt: now, updatedAt: now,
    };
    this.store.createDeliveryWebhook({ ...value, eventTypes: json(value.eventTypes) });
    return value;
  }

  list(businessSystemId: string): DeliveryWebhookSubscription[] {
    return this.store.listDeliveryWebhooks(businessSystemId).map((row: any) => this.subscription(row));
  }

  get(id: string): DeliveryWebhookSubscription | undefined {
    const row = this.store.getDeliveryWebhook(id) as any;
    return row ? this.subscription(row) : undefined;
  }

  update(id: string, patch: Partial<Pick<DeliveryWebhookSubscription, "targetUrl" | "eventTypes" | "secretRef" | "authKind" | "enabled" | "maxAttempts" | "backoffSeconds" | "timeoutSeconds">>): DeliveryWebhookSubscription | undefined {
    const current = this.get(id); if (!current) return undefined;
    const merged = { ...current, ...patch, ...(patch.eventTypes ? { eventTypes: [...new Set(patch.eventTypes)].filter((item): item is DeliveryEventType => allowed.has(item)) } : {}) };
    if (!safeUrl(merged.targetUrl) || !merged.eventTypes.length || !merged.secretRef) throw new Error("invalid delivery webhook update");
    const now = this.store.timestamp();
    this.store.updateDeliveryWebhook(id, { targetUrl: merged.targetUrl, eventTypes: json(merged.eventTypes), secretRef: merged.secretRef, authKind: merged.authKind, enabled: merged.enabled, maxAttempts: Math.max(1, Math.min(20, Math.trunc(merged.maxAttempts))), backoffSeconds: Math.max(1, Math.min(86400, Math.trunc(merged.backoffSeconds))), timeoutSeconds: Math.max(1, Math.min(300, Math.trunc(merged.timeoutSeconds))), updatedAt: now });
    return this.get(id);
  }

  delete(id: string): boolean { return this.store.deleteDeliveryWebhook(id); }

  getDelivery(id: string): DeliveryRecord | undefined {
    const row = this.store.getDelivery(id) as any;
    return row ? this.delivery(row) : undefined;
  }

  listDeliveries(subscriptionId?: string): DeliveryRecord[] {
    const rows = this.store.listDeliveries(subscriptionId);
    return rows.map((row: any) => this.delivery(row));
  }

  listSystemDeliveries(businessSystemId: string, limit = 100, projects?: ReadonlySet<string>) {
    const rows = this.store.recentDeliveries(businessSystemId, limit, projects);
    return rows.map(row => deliverySummary(this.delivery(row), row));
  }

  async retry(id: string): Promise<DeliveryRecord | undefined> {
    const changed = this.store.retryDelivery(id);
    const next = this.getDelivery(id);
    if (changed && next) { this.clearTimer(id); void this.deliver(next); }
    return next;
  }

  cancel(id: string): DeliveryRecord | undefined {
    if (this.store.cancelDelivery(id)) {
      this.clearTimer(id);
      this.inFlight.get(id)?.abort();
    }
    return this.getDelivery(id);
  }

  private subscription(row: DbRow): DeliveryWebhookSubscription {
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, targetUrl: row.target_url, eventTypes: parse(row.event_types) ?? [], secretRef: row.secret_ref, authKind: row.auth_kind, enabled: row.enabled === true || row.enabled === 1 || row.enabled === "1", maxAttempts: Number(row.max_attempts), backoffSeconds: Number(row.backoff_seconds), timeoutSeconds: Number(row.timeout_seconds), createdAt: row.created_at, updatedAt: row.updated_at };
  }
  private delivery(row: DbRow): DeliveryRecord {
    return { id: row.id, subscriptionId: row.subscription_id, eventId: row.event_id, eventType: row.event_type, payload: parse(row.payload) ?? {}, status: row.status, attempts: row.attempts, nextAttemptAt: row.next_attempt_at ?? undefined, lastError: row.last_error ?? undefined, responseStatus: row.response_status ?? undefined, responseSummary: row.response_summary ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private blockedTurnScope(inboxId: unknown): Record<string, unknown> | undefined {
    if (typeof inboxId !== "string") return;
    const envelope = this.store.getForemanMessage(inboxId);
    if (!envelope) return;
    const { inbox_id, business_system_id, project_id, run_id, unit_run_id } = this.store.talkMessageMetadata(envelope.messageId);
    if (inbox_id != null && inbox_id !== inboxId) return;
    if ([business_system_id, project_id, run_id, unit_run_id].some(value => value != null && (typeof value !== "string" || !value))) return;
    const project = typeof project_id === "string" ? this.store.getProject(project_id) : undefined;
    const run = typeof run_id === "string" ? this.store.getBusinessRun(run_id) : undefined;
    const businessSystemId = business_system_id ?? project?.businessSystemId ?? run?.businessSystemId;
    if (typeof businessSystemId !== "string" || !this.store.getBusinessSystem(businessSystemId)) return;
    if (project_id != null && project?.businessSystemId !== businessSystemId) return;
    if (run_id != null && run?.businessSystemId !== businessSystemId) return;
    if (unit_run_id != null || (project && run)) {
      const unitRunId = typeof unit_run_id === "string" ? unit_run_id : undefined;
      if (!run || !this.store.matchesDeliveryUnit(businessSystemId, run.id, project?.id, unitRunId)) return;
    }
    return { businessSystemId, projectId: project?.id, runId: run?.id, status: "blocked_environment" };
  }

  private payloadFor(event: Event): Record<string, unknown> {
    const source = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
    // Resolve only the persisted source turn; never forward its body, runtime error or unverified routing hints.
    const data = event.type === "foreman.runtime.blocked" ? this.blockedTurnScope(source.inboxId) ?? {} : source;
    const refs = (key: string) => Array.isArray(data[key]) ? data[key].filter((v): v is string => typeof v === "string").slice(0, 100) : [];
    const runId = typeof data.runId === "string" ? data.runId : typeof data.run_id === "string" ? data.run_id
      : event.type.startsWith("business-run.") && typeof data.id === "string" ? data.id : undefined;
    const run = runId ? this.store.getBusinessRun(runId) : undefined;
    const projectId = typeof data.projectId === "string" ? data.projectId : typeof data.project_id === "string" ? data.project_id : undefined;
    const artifactId = typeof data.artifactId === "string" ? data.artifactId : typeof data.id === "string" && (event.type === "artifact.created" || event.type === "material.created") ? data.id : undefined;
    const artifact = artifactId ? this.store.getArtifact(artifactId) : undefined;
    const businessSystemId = typeof data.businessSystemId === "string" ? data.businessSystemId : typeof data.business_system_id === "string" ? data.business_system_id : run?.businessSystemId ?? (artifact ? this.store.getProject(artifact.projectId)?.businessSystemId : undefined);
    const artifactRefs = refs("artifact_refs");
    if (artifact?.ref && !artifactRefs.includes(artifact.ref)) artifactRefs.push(artifact.ref);
    const materialRefs = refs("material_refs");
    if (artifact?.recordType === "material" && artifact.ref && !materialRefs.includes(artifact.ref)) materialRefs.push(artifact.ref);
    const fileRefs = refs("file_refs");
    for (const file of artifact?.files ?? []) if (typeof file.ref === "string" && !fileRefs.includes(file.ref)) fileRefs.push(file.ref);
    return { schema: "mao.delivery-event/1", event_id: event.id, event_type: this.normalizeEventType(event.type, data), occurred_at: event.createdAt,
      business_system_id: businessSystemId,
      project_id: projectId ?? artifact?.projectId,
      run_id: runId, artifact_refs: artifactRefs, material_refs: materialRefs, file_refs: fileRefs, status: typeof data.status === "string" ? data.status : run?.status,
      lineage: refs("lineage"), summary: typeof data.summary === "string" ? redact(data.summary.slice(0, 2000)) : undefined };
  }

  private normalizeEventType(type: string, data: Record<string, unknown>): DeliveryEventType | string {
    if (allowed.has(type)) return type;
    if (type === "business-run.created" || type === "business-run.retried") return "run.created";
    if (type === "business-run.completed") return "run.completed";
    if (type === "business-run.failed") return "run.failed";
    if (type === "business-conversion.created" && data.status === "completed") return "conversion.completed";
    if (type === "improvement.planned" || type === "improvement.requested") return "improvement.created";
    if (type === "human-action.updated") {
      const status = typeof data.status === "string" ? data.status : "";
      return ["answered", "validated", "applied", "cancelled", "expired", "rejected"].includes(status)
        ? "human-action.resolved" : "human-action.created";
    }
    if (type === "foreman.session.failed" || type === "foreman.runtime.blocked") return "foreman.failed";
    if (type === "constitution.updated") return "constitution.applied";
    return type;
  }

  private enqueueEvent(event: Event): string[] {
    if (this.closed) return [];
    const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
    const eventType = this.normalizeEventType(event.type, data);
    if (!allowed.has(eventType)) return [];
    const receipt = receiptFields(eventType, data);
    if (!receipt) return [];
    const payload = this.payloadFor(event);
    const systemId = payload.business_system_id;
    if (typeof systemId !== "string") return [];
    const subscriptions = this.list(systemId).filter(item => item.enabled && item.eventTypes.includes(eventType as DeliveryEventType));
    if (!subscriptions.length) return [];
    if (typeof payload.run_id === "string" && this.store.getBusinessRun(payload.run_id)?.trigger === "package-acceptance") return [];
    const result = eventType === "run.completed" || eventType === "run.failed";
    const resolved = result && typeof payload.run_id === "string"
      ? this.store.resolveRunDeliveryOutputs(systemId, payload.run_id) : [];
    const ids: string[] = [];
    for (const subscription of subscriptions) {
      const records = subscription.projectId ? resolved.filter(({ record }) => record.projectId === subscription.projectId) : resolved;
      if (subscription.projectId && subscription.projectId !== payload.project_id && (payload.project_id !== undefined || !records.length)) continue;
      const id = this.store.uuid(); const now = this.store.timestamp();
      const refs = (key: string, more: string[]) => [...new Set([...(payload[key] as string[]), ...more])].slice(0, 100);
      const lineage = records.flatMap(({ record }) => record.lineage ?? []);
      const deliveryPayload = { ...payload, ...receipt, delivery_id: id, project_id: payload.project_id ?? subscription.projectId,
        artifact_refs: refs("artifact_refs", records.filter(({ record }) => record.recordType === "artifact").map(({ ref }) => ref)),
        material_refs: refs("material_refs", records.filter(({ record }) => record.recordType === "material").map(({ ref }) => ref)),
        file_refs: refs("file_refs", records.flatMap(({ record }) => record.files?.map(({ ref }) => ref) ?? [])),
        lineage: refs("lineage", subscription.projectId ? this.store.projectDeliveryLineage(subscription.projectId, lineage) : lineage),
      };
      if (!this.store.createDelivery({ id, subscriptionId: subscription.id, eventId: event.id, eventType, payload: json(deliveryPayload), createdAt: now, updatedAt: now })) {
        // A coalesced block will have no second event to repair a failed insert.
        if (event.type === "foreman.runtime.blocked" && !this.store.hasDeliveryForEvent(subscription.id, event.id)) {
          throw new Error("Foreman block delivery was not persisted");
        }
        continue;
      }
      ids.push(id);
    }
    return ids;
  }

  private async deliver(record: DeliveryRecord): Promise<void> {
    if (this.closed || this.inFlight.has(record.id)) return;
    const controller = new AbortController();
    this.inFlight.set(record.id, controller);
    try {
      const subscription = this.get(record.subscriptionId);
      if (!subscription?.enabled) return;
      const eventData = settlementData(record, subscription);
      const settle = (token: string | undefined, outcome: Parameters<SqliteStore["settleDelivery"]>[3]) => {
        if (this.closed) return;
        const event = this.store.settleDelivery(record.id, token, this.clock.now().toISOString(), outcome, eventData);
        if (event) this.events.notifyCommitted(event);
        else if (outcome.status === "queued") {
          const row = this.store.getDelivery(record.id);
          if (row) this.schedule(row);
        }
      };
      if (record.attempts >= subscription.maxAttempts) {
        settle(undefined, { status: "failed", error: "delivery attempt budget exhausted" });
        return;
      }
      // Credential lookup does not hold a claim. Cancellation or another worker can win here.
      let secret: string | undefined;
      try { secret = await this.secrets.get(subscription.secretRef); }
      catch { secret = undefined; }
      if (this.closed || controller.signal.aborted) return;
      const now = this.clock.now();
      const token = this.store.uuid();
      const until = new Date(now.getTime() + (subscription.timeoutSeconds + 30) * 1000).toISOString();
      const attempt = this.store.claimDelivery(record.id, token, now.toISOString(), until);
      if (!attempt) return;
      const fail = (error: string, responseStatus?: number, summary?: string) => {
        const terminal = attempt >= subscription.maxAttempts;
        const delay = subscription.backoffSeconds * 1000 * 2 ** Math.min(attempt - 1, 8);
        const nextAttemptAt = terminal ? undefined : new Date(this.clock.now().getTime() + delay).toISOString();
        settle(token, { status: terminal ? "failed" : "queued", nextAttemptAt, error, responseStatus, summary });
      };
      if (!secret) { fail("delivery secret is unavailable"); return; }
      const body = JSON.stringify(record.payload);
      const timestamp = String(Math.floor(now.getTime() / 1000));
      const headers: Record<string, string> = { "content-type": "application/json", "x-mao-event-id": record.eventId, "x-mao-timestamp": timestamp };
      if (subscription.authKind === "hmac-sha256") headers["x-mao-signature"] = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
      else headers.authorization = `Bearer ${secret}`;
      const timer = setTimeout(() => controller.abort(), subscription.timeoutSeconds * 1000);
      let result: Response;
      let summary: string;
      try {
        result = await sendWebhook(this.ledger,this.fetcher,subscription,record.id,token,{ method: "POST", headers, body, signal: controller.signal });
        summary = redact((await result.text()).replaceAll(secret, "[REDACTED]").replace(/[\r\n]+/g, " ")).slice(0, 500);
        controller.signal.throwIfAborted();
      } catch (error) {
        if(error instanceof DeliveryUncertain){settle(token,{status:"failed",error:"result_unknown"});return;}
        fail(controller.signal.aborted ? "delivery request interrupted" : "delivery request failed");
        return;
      } finally { clearTimeout(timer); }
      if (result.ok) settle(token, { status: "delivered", responseStatus: result.status, summary });
      else fail(`HTTP ${result.status}`, result.status, summary);
    } finally { this.inFlight.delete(record.id); }
  }
}

export function verifyDeliverySignature(secret: string, timestamp: string, body: string, signature: string, maxSkewSeconds = 300): boolean {
  const seconds = Number(timestamp); if (!Number.isFinite(seconds) || Math.abs(new SystemClock().now().getTime() / 1000 - seconds) > maxSkewSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"); const presented = signature.replace(/^sha256=/i, "");
  try { return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(presented, "hex")); } catch { return false; }
}

// A disaster recovery snapshot may precede both the projection and an actual
// send. Deduplicate on the original event/subscription, never on a new delivery id.
export async function holdHistoricalDelivery(ledger:CommandLedger,subscriptionId:string,event:Event,
  id:string,type:string,payload:string) {
  const key=fingerprint([subscriptionId,event.id]);
  return ledger.run({operation:"restore.hold",scope:"delivery-event:"+key,actor:"maintenance",
    requestId:key,input:{subscriptionId,eventId:event.id}},async ctx=>{
    const {db,now}=ctx;
    const existing=await db.query("SELECT id FROM deliveries WHERE subscription_id=? AND event_id=?").get(subscriptionId,event.id);
    if(existing)return {result:{id:existing.id}};
    const at=new Date(now).toISOString();
    await db.query(`INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,last_error,created_at,updated_at)
      VALUES(?,?,?,?,?,'failed',0,'restore-review',?,?)`).run(id,subscriptionId,event.id,type,payload,at,at);
    const effect=await ctx.effect({kind:"webhook",target:"delivery:"+id,payload:[subscriptionId,event.id,payload]});
    await db.query("UPDATE management_effects SET state='uncertain' WHERE effect_id=?").run(effect);
    return {result:{id},evidence:{eventId:event.id,seq:event.seq}};
  });
}

/** Promise-only delivery manager for the Bun.SQL control plane. */
export class AsyncDeliveryWebhookManager {
  private readonly unsubscribe: () => void;
  private readonly poller: ReturnType<typeof setInterval>;
  private readonly inFlight = new Map<string, { controller: AbortController; task: Promise<void> }>();
  private sweep: Promise<void> | undefined;
  private wakeRequested = false;
  private closed = false;

  constructor(private readonly store: AsyncBusinessStore, private readonly secrets: SecretProvider, private readonly fetcher: typeof fetch = fetch, private readonly ledger?:LedgerSource) {
    this.unsubscribe = store.onEvent(() => this.wake());
    this.poller = setInterval(() => this.wake(), 1_000);
    (this.poller as unknown as { unref?(): void }).unref?.();
    this.wake();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribe();
    clearInterval(this.poller);
    const work = [...this.inFlight.values()];
    for (const { controller } of work) controller.abort();
    await Promise.allSettled([this.sweep, ...work.map(({ task }) => task)]);
  }

  private wake(): void {
    if (this.closed) return;
    if (this.sweep) {
      this.wakeRequested = true;
      return;
    }
    this.sweep = this.poll().catch(() => {
      // A failed scan leaves its cursor unchanged. The next poll retries that batch.
    }).finally(() => {
      this.sweep = undefined;
      if (this.wakeRequested) {
        this.wakeRequested = false;
        this.wake();
      }
    });
  }

  private async poll(): Promise<void> {
    const events = await this.store.eventsAfter(await this.store.deliveryEventCursor(), 100);
    const through=events.length?await this.store.deliveryRestoreBoundary():0;
    for (const event of events) {
      if (this.closed) return;
      await this.enqueue(event,event.seq<=through);
    }
    const last = events.at(-1);
    // Every event up to this position has been examined. If the process stopped
    // after an insert, replay uses the unique (subscription, event) constraint.
    if (last) await this.store.advanceDeliveryEventCursor(last.seq);
    if (this.closed || this.inFlight.size >= 16) return;
    for (const row of await this.store.listRecoverableDeliveries()) {
      if (this.closed || this.inFlight.size >= 16) break;
      this.startDelivery(this.delivery(row));
    }
  }
  private subscription(row: any): DeliveryWebhookSubscription { return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, targetUrl: row.target_url, eventTypes: parse(row.event_types) ?? [], secretRef: row.secret_ref, authKind: row.auth_kind, enabled: row.enabled === true || row.enabled === 1 || row.enabled === "1", maxAttempts: Number(row.max_attempts), backoffSeconds: Number(row.backoff_seconds), timeoutSeconds: Number(row.timeout_seconds), createdAt: row.created_at, updatedAt: row.updated_at }; }
  private delivery(row: any): DeliveryRecord { return { id: row.id, subscriptionId: row.subscription_id, eventId: row.event_id, eventType: row.event_type, payload: parse(row.payload) ?? {}, status: row.status, attempts: Number(row.attempts), nextAttemptAt: row.next_attempt_at ?? undefined, lastError: row.last_error ?? undefined, responseStatus: row.response_status ?? undefined, responseSummary: row.response_summary ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }; }
  async create(input: { businessSystemId: string; projectId?: string; targetUrl: string; eventTypes: string[]; secretRef: string; authKind?: DeliveryAuthKind; maxAttempts?: number; backoffSeconds?: number; timeoutSeconds?: number }) {
    if (!safeUrl(input.targetUrl)) throw new Error("target_url must be an HTTP(S) URL");
    const eventTypes = [...new Set(input.eventTypes)].filter((item): item is DeliveryEventType => allowed.has(item));
    if (!eventTypes.length || !input.secretRef) throw new Error("event_types and secret_ref are required");
    const now = this.store.timestamp();
    const value: DeliveryWebhookSubscription = {
      id: this.store.uuid(), businessSystemId: input.businessSystemId, projectId: input.projectId,
      targetUrl: input.targetUrl, eventTypes, secretRef: input.secretRef, authKind: input.authKind ?? "hmac-sha256",
      enabled: true, maxAttempts: Math.max(1, Math.min(20, Math.trunc(input.maxAttempts ?? 5))),
      backoffSeconds: Math.max(1, Math.min(86400, Math.trunc(input.backoffSeconds ?? 30))),
      timeoutSeconds: Math.max(1, Math.min(300, Math.trunc(input.timeoutSeconds ?? 15))), createdAt: now, updatedAt: now,
    };
    await this.store.createDeliveryWebhook({ ...value, eventTypes: JSON.stringify(eventTypes) });
    return value;
  }

  async list(systemId: string) { return (await this.store.listDeliveryWebhooks(systemId)).map((row) => this.subscription(row)); }
  async get(id: string) { const row = await this.store.getDeliveryWebhook(id); return row ? this.subscription(row) : undefined; }
  async update(id: string, patch: Record<string, unknown>) {
    const current = await this.get(id); if (!current) return undefined;
    const targetUrl = typeof patch.target_url === "string" ? patch.target_url : current.targetUrl;
    if (!/^https?:\/\//i.test(targetUrl)) throw new Error("target_url must be an HTTP(S) URL");
    const eventTypes = Array.isArray(patch.event_types) ? [...new Set(patch.event_types)].filter((item): item is DeliveryEventType => typeof item === "string" && (DELIVERY_EVENT_TYPES as readonly string[]).includes(item)) : current.eventTypes;
    if (!eventTypes.length) throw new Error("event_types must contain supported events");
    if (patch.secret_ref !== undefined && (typeof patch.secret_ref !== "string" || !patch.secret_ref || patch.secret_ref.length > 512)) throw new Error("secret_ref is invalid");
    if (patch.auth_kind !== undefined && patch.auth_kind !== "bearer" && patch.auth_kind !== "hmac-sha256") throw new Error("auth_kind is invalid");
    const bounded = (value: unknown, currentValue: number, minimum: number, maximum: number, name: string) => {
      if (value === undefined) return currentValue;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`${name} is out of range`);
      return value;
    };
    const updated = { ...current, targetUrl, eventTypes,
      ...(typeof patch.secret_ref === "string" ? { secretRef: patch.secret_ref } : {}),
      ...(patch.auth_kind === "bearer" || patch.auth_kind === "hmac-sha256" ? { authKind: patch.auth_kind } : {}),
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      maxAttempts: bounded(patch.max_attempts, current.maxAttempts, 1, 20, "max_attempts"),
      backoffSeconds: bounded(patch.backoff_seconds, current.backoffSeconds, 1, 86400, "backoff_seconds"),
      timeoutSeconds: bounded(patch.timeout_seconds, current.timeoutSeconds, 1, 300, "timeout_seconds"),
      updatedAt: this.store.timestamp() };
    await this.store.updateDeliveryWebhook(id, { ...updated, eventTypes: JSON.stringify(updated.eventTypes) }); return this.get(id);
  }
  async remove(id: string) { return this.store.deleteDeliveryWebhook(id); }
  async listDeliveries(subscriptionId?: string) { return (await this.store.listDeliveries(subscriptionId)).map((row) => this.delivery(row)); }
  async listSystemDeliveries(businessSystemId: string, limit = 100, projects?: ReadonlySet<string>) {
    const rows = await this.store.recentDeliveries(businessSystemId, limit, projects);
    return rows.map(row => deliverySummary(this.delivery(row), row));
  }

  async getDelivery(id: string) { const row = await this.store.getDelivery(id); return row ? this.delivery(row) : undefined; }

  async retry(id: string) {
    const changed = await this.store.retryDelivery(id);
    const record = await this.getDelivery(id);
    if (changed && record) this.startDelivery(record);
    return record;
  }

  async cancel(id: string) {
    if (await this.store.cancelDelivery(id)) this.inFlight.get(id)?.controller.abort();
    return this.getDelivery(id);
  }

  private async enqueue(event: Event,historical:boolean): Promise<void> {
    const aliases: Record<string, DeliveryEventType> = {
      "business-run.created": "run.created", "business-run.retried": "run.created", "business.run.retried": "run.created",
      "business-run.completed": "run.completed", "business-run.failed": "run.failed",
      "business.improvement.created": "improvement.created", "improvement.planned": "improvement.created",
      "foreman.session.failed": "foreman.failed", "foreman.runtime.blocked": "foreman.failed",
      "constitution.updated": "constitution.applied",
    };
    const rawData = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
    // A full-mode store may share its SQLite database with the archive service.
    // The transactional writer has already selected the eligible subscriptions.
    if (rawData.deliveryStaged === true && ["business-run.created", "run.started", "run.completed", "run.failed"].includes(event.type)) return;
    const type = event.type === "human-action.updated"
      ? (["answered", "validated", "applied", "cancelled", "expired", "rejected"].includes(String(rawData.status)) ? "human-action.resolved" : "human-action.created")
      : aliases[event.type] ?? event.type;
    if (!allowed.has(type)) return;
    const receipt = receiptFields(type, rawData);
    if (!receipt) return;
    const data = rawData;
    const systemId = data.businessSystemId ?? data.business_system_id;
    if (typeof systemId !== "string") return;
    const subscriptions = (await this.store.listEventDeliveryWebhooks(systemId, event)).map((row) => this.subscription(row))
      .filter(({ eventTypes }) => eventTypes.includes(type as DeliveryEventType));
    if (!subscriptions.length) return;
    const runId = data.runId ?? data.run_id ?? (event.type.startsWith("business-run.") ? data.id : undefined);
    const projectId = data.projectId ?? data.project_id;
    const refs = (key: string) => Array.isArray(data[key]) ? data[key].filter((ref): ref is string => typeof ref === "string") : [];
    const isRunResult = type === "run.completed" || type === "run.failed";
    const resolved = isRunResult && typeof runId === "string"
      ? await this.store.resolveRunDeliveryOutputs(systemId, runId, data.unitOutputs) : [];

    for (const subscription of subscriptions) {
      const records = subscription.projectId ? resolved.filter(({ record }) => record.projectId === subscription.projectId) : resolved;
      if (subscription.projectId && subscription.projectId !== projectId && (projectId !== undefined || !records.length)) continue;
      const id = this.store.uuid();
      const unique = (values: string[]) => [...new Set(values)].slice(0, 100);
      const direct = (key: string) => subscription.projectId && projectId === undefined ? [] : refs(key);
      const lineage = [...refs("lineage"), ...records.flatMap(({ record }) => record.lineage ?? [])];
      const payload = {
        ...receipt, schema: "mao.delivery-event/1", event_id: event.id, event_type: type, occurred_at: event.createdAt,
        business_system_id: systemId, project_id: projectId ?? subscription.projectId, run_id: runId, status: data.status, delivery_id: id,
        artifact_refs: unique([...direct("artifact_refs"), ...records.filter(({ record }) => record.recordType === "artifact").map(({ ref }) => ref)]),
        material_refs: unique([...direct("material_refs"), ...records.filter(({ record }) => record.recordType === "material").map(({ ref }) => ref)]),
        file_refs: unique([...direct("file_refs"), ...records.flatMap(({ record }) => record.files?.map(({ ref }) => ref) ?? [])]),
        lineage: subscription.projectId ? await this.store.projectDeliveryLineage(subscription.projectId, lineage) : unique(lineage),
      };
      if(historical){
        if(!this.ledger)rejectManagement("MANAGEMENT_RECOVERY_REQUIRED");
        await holdHistoricalDelivery(await this.ledger(),subscription.id,event,id,type,JSON.stringify(payload));
        continue;
      }
      const now = this.store.timestamp();
      await this.store.createDelivery({ id, subscriptionId: subscription.id, eventId: event.id, eventType: type, payload: JSON.stringify(payload), createdAt: now, updatedAt: now });
    }
  }

  private startDelivery(record: DeliveryRecord): void {
    if (this.closed || this.inFlight.has(record.id) || this.inFlight.size >= 16) return;
    const controller = new AbortController();
    const task = this.deliver(record, controller).catch(() => {
      // A failed settlement leaves its claim recoverable when the lease expires.
    }).finally(() => { this.inFlight.delete(record.id); });
    this.inFlight.set(record.id, { controller, task });
  }

  private async deliver(record: DeliveryRecord, controller: AbortController): Promise<void> {
    const subscription = await this.get(record.subscriptionId);
    if (!subscription?.enabled || controller.signal.aborted) return;
    const eventData = settlementData(record, subscription);
    if (record.attempts >= subscription.maxAttempts) {
      await this.store.failExhaustedDelivery(record.id, eventData);
      return;
    }
    // Read the credential before owning a lease, since the provider has its own timeout.
    const secret = await this.secrets.get(subscription.secretRef).catch(() => undefined);
    if (controller.signal.aborted) return;
    const token = this.store.uuid();
    const claimUntil = new Date(this.store.clock.now().getTime() + (subscription.timeoutSeconds + 30) * 1000).toISOString();
    const claimed = await this.store.claimDelivery(record.id, token, claimUntil);
    if (!claimed) return;
    const attempt = Number(claimed.attempts);
    const fail = (error: string, responseStatus?: number, summary?: string) => {
      const terminal = attempt >= subscription.maxAttempts;
      const delay = subscription.backoffSeconds * 1000 * 2 ** Math.min(attempt - 1, 8);
      const nextAttemptAt = terminal ? undefined : new Date(this.store.clock.now().getTime() + delay).toISOString();
      return this.store.settleDelivery(record.id, token, { status: terminal ? "failed" : "queued", nextAttemptAt, error, responseStatus, summary }, eventData);
    };
    if (!secret) {
      await fail("delivery secret is unavailable");
      return;
    }
    const body = JSON.stringify(this.delivery(claimed).payload);
    const timestamp = String(Math.floor(this.store.clock.now().getTime() / 1000));
    const headers: Record<string, string> = { "content-type": "application/json", "x-mao-event-id": record.eventId, "x-mao-timestamp": timestamp };
    if (subscription.authKind === "hmac-sha256") headers["x-mao-signature"] = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
    else headers.authorization = `Bearer ${secret}`;
    const timer = setTimeout(() => controller.abort(), subscription.timeoutSeconds * 1000);
    let outcome: { status: number; ok: boolean; summary: string };
    try {
      controller.signal.throwIfAborted();
      const response = await sendWebhook(this.ledger,this.fetcher,subscription,record.id,token,{ method: "POST", headers, body, signal: controller.signal });
      const summary = redact((await response.text()).replaceAll(secret, "[REDACTED]").replace(/[\r\n]+/g, " ")).slice(0, 500);
      outcome = { status: response.status, ok: response.ok, summary };
    } catch (error) {
      if(error instanceof DeliveryUncertain){
        await this.store.settleDelivery(record.id,token,{status:"failed",error:"result_unknown"},eventData);
        return;
      }
      await fail(controller.signal.aborted ? "delivery request interrupted" : "delivery request failed");
      return;
    } finally {
      clearTimeout(timer);
    }
    if (outcome.ok) await this.store.settleDelivery(record.id, token, { status: "delivered", responseStatus: outcome.status, summary: outcome.summary }, eventData);
    else await fail(`HTTP ${outcome.status}`, outcome.status, outcome.summary);
  }
}
