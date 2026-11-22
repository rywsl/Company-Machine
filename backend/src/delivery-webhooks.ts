import { createHmac, timingSafeEqual } from "node:crypto";
import type { Event } from "./models";
import type { EventBus } from "./event-bus";
import type { SqliteStore } from "./db";
import type { SecretProvider } from "./providers";
import type { AsyncBusinessStore } from "./async-db";
import { SystemClock, type Clock } from "./legacy/foundation";

export type DeliveryAuthKind = "hmac-sha256" | "bearer";
export type DeliveryStatus = "queued" | "delivering" | "delivered" | "failed" | "cancelled";
export const DELIVERY_EVENT_TYPES = [
  "run.created", "run.started", "run.completed", "run.failed", "artifact.created", "material.created",
  "conversion.completed", "delivery.completed", "delivery.failed", "improvement.created",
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
const redact = (value: string) => value.replace(/(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");

export class DeliveryWebhookManager {
  private readonly unsubscribe: () => boolean;
  private readonly inFlight = new Set<string>();
  private closed = false;
  private readonly clock: Clock;
  constructor(
    private readonly store: SqliteStore,
    private readonly events: EventBus,
    private readonly secrets: SecretProvider,
    private readonly fetcher: typeof fetch = fetch,
    clock: Clock = new SystemClock(),
  ) {
    this.clock = clock;
    this.ensureSchema();
    this.unsubscribe = events.subscribe((event) => { void this.enqueueEvent(event); });
    void this.recover();
  }

  close(): void { this.closed = true; this.unsubscribe(); }

  private async recover(): Promise<void> {
    const rows = this.store.db.query("SELECT * FROM deliveries WHERE status IN ('queued','delivering') ORDER BY created_at,id").all() as DbRow[];
    for (const row of rows) {
      const record = this.delivery(row);
      if (record.status === "delivering") this.store.db.query("UPDATE deliveries SET status='queued',updated_at=? WHERE id=?").run(this.store.timestamp(), record.id);
      void this.deliver({ ...record, status: "queued" });
    }
  }

  private ensureSchema(): void {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS delivery_webhooks (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT,
        target_url TEXT NOT NULL, event_types TEXT NOT NULL, secret_ref TEXT NOT NULL,
        auth_kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        max_attempts INTEGER NOT NULL DEFAULT 5, backoff_seconds INTEGER NOT NULL DEFAULT 30,
        timeout_seconds INTEGER NOT NULL DEFAULT 15, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS delivery_webhooks_system ON delivery_webhooks(business_system_id, enabled);
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, event_id TEXT NOT NULL,
        event_type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT,
        response_status INTEGER, response_summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(subscription_id, event_id)
      );
      CREATE INDEX IF NOT EXISTS deliveries_subscription ON deliveries(subscription_id, created_at);
    `);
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
    this.store.db.query(`INSERT INTO delivery_webhooks (id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,enabled,max_attempts,backoff_seconds,timeout_seconds,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(value.id, value.businessSystemId, value.projectId ?? null, value.targetUrl, json(value.eventTypes), value.secretRef, value.authKind, Number(value.enabled), value.maxAttempts, value.backoffSeconds, value.timeoutSeconds, now, now);
    return value;
  }

  list(businessSystemId: string): DeliveryWebhookSubscription[] {
    return this.store.db.query("SELECT * FROM delivery_webhooks WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId).map((row: any) => this.subscription(row));
  }

  get(id: string): DeliveryWebhookSubscription | undefined {
    const row = this.store.db.query("SELECT * FROM delivery_webhooks WHERE id=?").get(id) as any;
    return row ? this.subscription(row) : undefined;
  }

  update(id: string, patch: Partial<Pick<DeliveryWebhookSubscription, "targetUrl" | "eventTypes" | "secretRef" | "authKind" | "enabled" | "maxAttempts" | "backoffSeconds" | "timeoutSeconds">>): DeliveryWebhookSubscription | undefined {
    const current = this.get(id); if (!current) return undefined;
    const merged = { ...current, ...patch, ...(patch.eventTypes ? { eventTypes: [...new Set(patch.eventTypes)].filter((item): item is DeliveryEventType => allowed.has(item)) } : {}) };
    if (!safeUrl(merged.targetUrl) || !merged.eventTypes.length || !merged.secretRef) throw new Error("invalid delivery webhook update");
    const now = this.store.timestamp();
    this.store.db.query("UPDATE delivery_webhooks SET target_url=?,event_types=?,secret_ref=?,auth_kind=?,enabled=?,max_attempts=?,backoff_seconds=?,timeout_seconds=?,updated_at=? WHERE id=?")
      .run(merged.targetUrl, json(merged.eventTypes), merged.secretRef, merged.authKind, Number(merged.enabled), Math.max(1, Math.min(20, Math.trunc(merged.maxAttempts))), Math.max(1, Math.min(86400, Math.trunc(merged.backoffSeconds))), Math.max(1, Math.min(300, Math.trunc(merged.timeoutSeconds))), now, id);
    return this.get(id);
  }

  delete(id: string): boolean { const result = this.store.db.query("DELETE FROM delivery_webhooks WHERE id=?").run(id); return (result.changes ?? 0) > 0; }

  getDelivery(id: string): DeliveryRecord | undefined {
    const row = this.store.db.query("SELECT * FROM deliveries WHERE id=?").get(id) as any;
    return row ? this.delivery(row) : undefined;
  }

  listDeliveries(subscriptionId?: string): DeliveryRecord[] {
    const rows = subscriptionId ? this.store.db.query("SELECT * FROM deliveries WHERE subscription_id=? ORDER BY created_at,id").all(subscriptionId) : this.store.db.query("SELECT * FROM deliveries ORDER BY created_at,id").all();
    return rows.map((row: any) => this.delivery(row));
  }

  async retry(id: string): Promise<DeliveryRecord | undefined> {
    const record = this.getDelivery(id); if (!record) return undefined;
    this.store.db.query("UPDATE deliveries SET status='queued',next_attempt_at=NULL,last_error=NULL,updated_at=? WHERE id=?").run(this.store.timestamp(), id);
    const next = this.getDelivery(id); if (next) void this.deliver(next);
    return next;
  }

  cancel(id: string): DeliveryRecord | undefined {
    this.store.db.query("UPDATE deliveries SET status='cancelled',updated_at=? WHERE id=? AND status NOT IN ('delivered','cancelled')").run(this.store.timestamp(), id);
    return this.getDelivery(id);
  }

  private subscription(row: DbRow): DeliveryWebhookSubscription {
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, targetUrl: row.target_url, eventTypes: parse(row.event_types) ?? [], secretRef: row.secret_ref, authKind: row.auth_kind, enabled: Boolean(row.enabled), maxAttempts: row.max_attempts, backoffSeconds: row.backoff_seconds, timeoutSeconds: row.timeout_seconds, createdAt: row.created_at, updatedAt: row.updated_at };
  }
  private delivery(row: DbRow): DeliveryRecord {
    return { id: row.id, subscriptionId: row.subscription_id, eventId: row.event_id, eventType: row.event_type, payload: parse(row.payload) ?? {}, status: row.status, attempts: row.attempts, nextAttemptAt: row.next_attempt_at ?? undefined, lastError: row.last_error ?? undefined, responseStatus: row.response_status ?? undefined, responseSummary: row.response_summary ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private payloadFor(event: Event): Record<string, unknown> {
    const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {};
    const refs = (key: string) => Array.isArray(data[key]) ? data[key].filter((v): v is string => typeof v === "string").slice(0, 100) : [];
    const runId = typeof data.runId === "string" ? data.runId : typeof data.run_id === "string" ? data.run_id : undefined;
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
    if (type === "machine.run.completed" || type === "business-run.completed") return "run.completed";
    if (type === "machine.run.failed" || type === "business-run.failed") return "run.failed";
    if (type === "business-conversion.created" && data.status === "completed") return "conversion.completed";
    if (type === "improvement.planned" || type === "improvement.requested") return "improvement.created";
    return type;
  }

  private async enqueueEvent(event: Event): Promise<void> {
    if (this.closed) return;
    if (event.type === "delivery.completed" || event.type === "delivery.failed") return;
    const eventType = this.normalizeEventType(event.type, event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {});
    if (!allowed.has(eventType)) return;
    const payload = this.payloadFor(event);
    const systemId = payload.business_system_id;
    if (typeof systemId !== "string") return;
    const normalizedEventType = eventType as DeliveryEventType;
    for (const subscription of this.list(systemId).filter((item) => item.enabled && item.eventTypes.includes(normalizedEventType)
      && (!item.projectId || item.projectId === payload.project_id))) {
      const id = this.store.uuid(); const now = this.store.timestamp();
      const deliveryPayload = { ...payload, delivery_id: id };
      try {
        this.store.db.query("INSERT INTO deliveries (id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,'queued',0,?,?)")
          .run(id, subscription.id, event.id, eventType, json(deliveryPayload), now, now);
      } catch { continue; }
      const record = this.getDelivery(id); if (record) void this.deliver(record);
    }
  }

  private async deliver(record: DeliveryRecord): Promise<void> {
    if (this.closed) return;
    if (this.inFlight.has(record.id)) return; this.inFlight.add(record.id);
    try {
      const subscription = this.get(record.subscriptionId); if (!subscription || !subscription.enabled || record.status === "cancelled" || record.status === "delivered") return;
      const secret = await this.secrets.get(subscription.secretRef);
      if (!secret) { this.fail(record, "delivery secret is unavailable", undefined, subscription); return; }
      const body = JSON.stringify(record.payload); const timestamp = String(Math.floor(this.clock.now().getTime() / 1000));
      const headers: Record<string, string> = { "content-type": "application/json", "x-mao-event-id": record.eventId, "x-mao-timestamp": timestamp };
      if (subscription.authKind === "hmac-sha256") headers["x-mao-signature"] = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
      else headers.authorization = `Bearer ${secret}`;
      this.store.db.query("UPDATE deliveries SET status='delivering',attempts=attempts+1,updated_at=? WHERE id=?").run(this.store.timestamp(), record.id);
      const attempt = (this.getDelivery(record.id)?.attempts ?? record.attempts + 1);
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), subscription.timeoutSeconds * 1000);
      let result: Response;
      try { result = await this.fetcher(subscription.targetUrl, { method: "POST", headers, body, signal: controller.signal }); }
      catch (error) { clearTimeout(timer); this.fail(this.getDelivery(record.id) ?? record, error instanceof Error ? error.message : "delivery request failed", undefined, subscription, attempt); return; }
      clearTimeout(timer);
      if (this.closed) return;
      const summary = (await result.text().catch(() => "")).replace(/[\r\n]+/g, " ").slice(0, 500);
      if (result.ok) {
        this.store.db.query("UPDATE deliveries SET status='delivered',response_status=?,response_summary=?,updated_at=? WHERE id=?").run(result.status, summary, this.store.timestamp(), record.id);
        this.events.publish("delivery.completed", { delivery_id: record.id, business_system_id: subscription.businessSystemId, project_id: subscription.projectId, status: "delivered", event_id: record.eventId });
      }
      else this.fail(this.getDelivery(record.id) ?? record, `HTTP ${result.status}`, result.status, subscription, attempt, summary);
    } finally { this.inFlight.delete(record.id); }
  }

  private fail(record: DeliveryRecord, error: string, responseStatus?: number, subscription?: DeliveryWebhookSubscription, attempt = record.attempts, summary?: string): void {
    const target = subscription ?? this.get(record.subscriptionId); if (!target) return;
    const terminal = attempt >= target.maxAttempts;
    const nextAttemptAt = terminal ? null : new Date(this.clock.now().getTime() + target.backoffSeconds * 1000 * 2 ** Math.min(attempt - 1, 8)).toISOString();
    this.store.db.query("UPDATE deliveries SET status=?,next_attempt_at=?,last_error=?,response_status=?,response_summary=?,updated_at=? WHERE id=?")
      .run(terminal ? "failed" : "queued", nextAttemptAt, error.slice(0, 500), responseStatus ?? null, summary ?? null, this.store.timestamp(), record.id);
    if (terminal) this.events.publish("delivery.failed", { delivery_id: record.id, business_system_id: target.businessSystemId, project_id: target.projectId, status: "failed", event_id: record.eventId });
    if (!terminal) setTimeout(() => { const current = this.getDelivery(record.id); if (current?.status === "queued") void this.deliver(current); }, Math.min(2 ** Math.min(attempt - 1, 8) * target.backoffSeconds * 1000, 60_000));
  }
}

export function verifyDeliverySignature(secret: string, timestamp: string, body: string, signature: string, maxSkewSeconds = 300): boolean {
  const seconds = Number(timestamp); if (!Number.isFinite(seconds) || Math.abs(new SystemClock().now().getTime() / 1000 - seconds) > maxSkewSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"); const presented = signature.replace(/^sha256=/i, "");
  try { return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(presented, "hex")); } catch { return false; }
}

/** Promise-only delivery manager for the Bun.SQL control plane. */
export class AsyncDeliveryWebhookManager {
  private readonly unsubscribe: () => void;
  constructor(private readonly store: AsyncBusinessStore, private readonly secrets: SecretProvider, private readonly fetcher: typeof fetch = fetch) {
    this.unsubscribe = store.onEvent((event) => this.enqueue(event));
    void this.recover();
  }
  async close(): Promise<void> { this.unsubscribe(); }
  private async init(): Promise<void> {
    for (const sql of [
      "CREATE TABLE IF NOT EXISTS delivery_webhooks (id TEXT PRIMARY KEY,business_system_id TEXT NOT NULL,project_id TEXT,target_url TEXT NOT NULL,event_types TEXT NOT NULL,secret_ref TEXT NOT NULL,auth_kind TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,max_attempts INTEGER NOT NULL DEFAULT 5,backoff_seconds INTEGER NOT NULL DEFAULT 30,timeout_seconds INTEGER NOT NULL DEFAULT 15,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY,subscription_id TEXT NOT NULL,event_id TEXT NOT NULL,event_type TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT,response_status INTEGER,response_summary TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(subscription_id,event_id))",
    ]) await this.store.db.exec(sql);
  }
  private async ready() { await this.init(); }
  private async recover(): Promise<void> {
    await this.ready();
    const rows = await this.store.db.query("SELECT * FROM deliveries WHERE status IN ('queued','delivering') ORDER BY created_at,id").all();
    for (const row of rows) {
      const record = this.delivery(row);
      if (record.status === "delivering") await this.store.db.query("UPDATE deliveries SET status='queued',updated_at=? WHERE id=?").run(this.store.timestamp(), record.id);
      void this.deliver({ ...record, status: "queued" });
    }
  }
  private subscription(row: any): DeliveryWebhookSubscription { return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, targetUrl: row.target_url, eventTypes: parse(row.event_types) ?? [], secretRef: row.secret_ref, authKind: row.auth_kind, enabled: Boolean(row.enabled), maxAttempts: Number(row.max_attempts), backoffSeconds: Number(row.backoff_seconds), timeoutSeconds: Number(row.timeout_seconds), createdAt: row.created_at, updatedAt: row.updated_at }; }
  private delivery(row: any): DeliveryRecord { return { id: row.id, subscriptionId: row.subscription_id, eventId: row.event_id, eventType: row.event_type, payload: parse(row.payload) ?? {}, status: row.status, attempts: Number(row.attempts), nextAttemptAt: row.next_attempt_at ?? undefined, lastError: row.last_error ?? undefined, responseStatus: row.response_status ?? undefined, responseSummary: row.response_summary ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }; }
  async create(input: { businessSystemId: string; projectId?: string; targetUrl: string; eventTypes: string[]; secretRef: string; authKind?: DeliveryAuthKind; maxAttempts?: number; backoffSeconds?: number; timeoutSeconds?: number }) { await this.ready(); if (!/^https?:\/\//i.test(input.targetUrl)) throw new Error("target_url must be an HTTP(S) URL"); const events = [...new Set(input.eventTypes)].filter((item): item is DeliveryEventType => (DELIVERY_EVENT_TYPES as readonly string[]).includes(item)); if (!events.length || !input.secretRef) throw new Error("event_types and secret_ref are required"); const now = this.store.timestamp(); const value: DeliveryWebhookSubscription = { id: this.store.uuid(), businessSystemId: input.businessSystemId, projectId: input.projectId, targetUrl: input.targetUrl, eventTypes: events, secretRef: input.secretRef, authKind: input.authKind ?? "hmac-sha256", enabled: true, maxAttempts: Math.max(1, Math.min(20, Math.trunc(input.maxAttempts ?? 5))), backoffSeconds: Math.max(1, Math.min(86400, Math.trunc(input.backoffSeconds ?? 30))), timeoutSeconds: Math.max(1, Math.min(300, Math.trunc(input.timeoutSeconds ?? 15))), createdAt: now, updatedAt: now }; await this.store.db.query("INSERT INTO delivery_webhooks(id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,enabled,max_attempts,backoff_seconds,timeout_seconds,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(value.id, value.businessSystemId, value.projectId ?? null, value.targetUrl, JSON.stringify(value.eventTypes), value.secretRef, value.authKind, 1, value.maxAttempts, value.backoffSeconds, value.timeoutSeconds, now, now); return value; }
  async list(systemId: string) { await this.ready(); const rows = await this.store.db.query("SELECT * FROM delivery_webhooks WHERE business_system_id=? ORDER BY created_at,id").all(systemId); return rows.map((row) => this.subscription(row)); }
  async get(id: string) { await this.ready(); const row = await this.store.db.query("SELECT * FROM delivery_webhooks WHERE id=?").get(id); return row ? this.subscription(row) : undefined; }
  async update(id: string, patch: Record<string, unknown>) { const current = await this.get(id); if (!current) return undefined; const updated = { ...current, ...(typeof patch.target_url === "string" ? { targetUrl: patch.target_url } : {}), ...(Array.isArray(patch.event_types) ? { eventTypes: patch.event_types } : {}), ...(typeof patch.secret_ref === "string" ? { secretRef: patch.secret_ref } : {}), ...(patch.auth_kind === "bearer" || patch.auth_kind === "hmac-sha256" ? { authKind: patch.auth_kind } : {}), ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}), updatedAt: this.store.timestamp() }; await this.store.db.query("UPDATE delivery_webhooks SET target_url=?,event_types=?,secret_ref=?,auth_kind=?,enabled=?,updated_at=? WHERE id=?").run(updated.targetUrl, JSON.stringify(updated.eventTypes), updated.secretRef, updated.authKind, updated.enabled ? 1 : 0, updated.updatedAt, id); return this.get(id); }
  async remove(id: string) { await this.ready(); return Boolean((await this.store.db.query("DELETE FROM delivery_webhooks WHERE id=?").run(id)).changes); }
  async listDeliveries(subscriptionId?: string) { await this.ready(); const rows = subscriptionId ? await this.store.db.query("SELECT * FROM deliveries WHERE subscription_id=? ORDER BY created_at,id").all(subscriptionId) : await this.store.db.query("SELECT * FROM deliveries ORDER BY created_at,id").all(); return rows.map((row) => this.delivery(row)); }
  async getDelivery(id: string) { await this.ready(); const row = await this.store.db.query("SELECT * FROM deliveries WHERE id=?").get(id); return row ? this.delivery(row) : undefined; }
  async retry(id: string) { await this.store.db.query("UPDATE deliveries SET status='queued',next_attempt_at=NULL,last_error=NULL,updated_at=? WHERE id=?").run(this.store.timestamp(), id); const value = await this.getDelivery(id); if (value) void this.deliver(value); return value; }
  async cancel(id: string) { await this.store.db.query("UPDATE deliveries SET status='cancelled',updated_at=? WHERE id=? AND status NOT IN ('delivered','cancelled')").run(this.store.timestamp(), id); return this.getDelivery(id); }
  private async enqueue(event: Event): Promise<void> { const allowed = new Set<string>(DELIVERY_EVENT_TYPES); if (event.type === "delivery.completed" || event.type === "delivery.failed") return; const type = event.type === "business-run.created" ? "run.created" : event.type === "business-run.completed" ? "run.completed" : event.type === "business-run.failed" ? "run.failed" : event.type === "business-conversion.created" ? "conversion.completed" : event.type === "improvement.planned" ? "improvement.created" : event.type; if (!allowed.has(type)) return; const data = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Record<string, unknown> : {}; const systemId = typeof data.businessSystemId === "string" ? data.businessSystemId : typeof data.business_system_id === "string" ? data.business_system_id : undefined; if (!systemId) return; const subscriptions = await this.list(systemId); for (const subscription of subscriptions.filter((item) => item.enabled && item.eventTypes.includes(type as DeliveryEventType) && (!item.projectId || item.projectId === data.projectId || item.projectId === data.project_id))) { const id = this.store.uuid(); const payload = { schema: "mao.delivery-event/1", event_id: event.id, event_type: type, occurred_at: event.createdAt, business_system_id: systemId, project_id: data.projectId ?? data.project_id, run_id: data.runId ?? data.run_id, artifact_refs: Array.isArray(data.artifact_refs) ? data.artifact_refs : [], material_refs: Array.isArray(data.material_refs) ? data.material_refs : [], file_refs: Array.isArray(data.file_refs) ? data.file_refs : [], status: data.status, lineage: Array.isArray(data.lineage) ? data.lineage : [], delivery_id: id }; const now = this.store.timestamp(); try { await this.store.db.query("INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,'queued',0,?,?)").run(id, subscription.id, event.id, type, JSON.stringify(payload), now, now); } catch { continue; } const record = await this.getDelivery(id); if (record) void this.deliver(record); } }
  private async deliver(record: DeliveryRecord): Promise<void> { const subscription = await this.get(record.subscriptionId); if (!subscription || !subscription.enabled || record.status === "cancelled" || record.status === "delivered") return; const secret = await this.secrets.get(subscription.secretRef); if (!secret) { await this.fail(record, "delivery secret is unavailable", undefined, subscription); return; } const body = JSON.stringify(record.payload); const timestamp = String(Math.floor(this.store.clock.now().getTime() / 1000)); const headers: Record<string, string> = { "content-type": "application/json", "x-mao-event-id": record.eventId, "x-mao-timestamp": timestamp }; if (subscription.authKind === "hmac-sha256") headers["x-mao-signature"] = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`; else headers.authorization = `Bearer ${secret}`; await this.store.db.query("UPDATE deliveries SET status='delivering',attempts=attempts+1,updated_at=? WHERE id=?").run(this.store.timestamp(), record.id); const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), subscription.timeoutSeconds * 1000); let result: Response; try { result = await this.fetcher(subscription.targetUrl, { method: "POST", headers, body, signal: controller.signal }); } catch (error) { clearTimeout(timer); await this.fail(await this.getDelivery(record.id) ?? record, error instanceof Error ? error.message : "delivery request failed", undefined, subscription); return; } clearTimeout(timer); const summary = (await result.text().catch(() => "")).replace(/[\r\n]+/g, " ").slice(0, 500); if (result.ok) { await this.store.db.query("UPDATE deliveries SET status='delivered',response_status=?,response_summary=?,updated_at=? WHERE id=?").run(result.status, summary, this.store.timestamp(), record.id); await this.store.appendEvent("delivery.completed", { delivery_id: record.id, business_system_id: subscription.businessSystemId, project_id: subscription.projectId, status: "delivered", event_id: record.eventId }); } else await this.fail(await this.getDelivery(record.id) ?? record, `HTTP ${result.status}`, result.status, subscription, summary); }
  private async fail(record: DeliveryRecord, error: string, responseStatus: number | undefined, subscription: DeliveryWebhookSubscription, summary?: string) { const attempt = record.attempts + 1; const terminal = attempt >= subscription.maxAttempts; await this.store.db.query("UPDATE deliveries SET status=?,next_attempt_at=?,last_error=?,response_status=?,response_summary=?,updated_at=? WHERE id=?").run(terminal ? "failed" : "queued", terminal ? null : new Date(this.store.clock.now().getTime() + subscription.backoffSeconds * 1000).toISOString(), error.slice(0, 500), responseStatus ?? null, summary ?? null, this.store.timestamp(), record.id); if (terminal) await this.store.appendEvent("delivery.failed", { delivery_id: record.id, business_system_id: subscription.businessSystemId, project_id: subscription.projectId, status: "failed", event_id: record.eventId }); }
}
