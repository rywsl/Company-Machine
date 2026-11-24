import { createHash } from "node:crypto";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import type { Artifact, BusinessConversion, BusinessRun, BusinessSystem, BusinessUnit, Event, ForemanEnvelope, Project, ProjectSource, SecretRequest, SecretRequestStatus, TalkMessage, UnitRun } from "./models";
import type { IngressRequest, IngressRoute } from "./db";
import type { AsyncStorageProviders } from "./storage-factory";
import type { AsyncStateDatabase } from "./state-database";
import { buildInClause, insertIgnore, upsert } from "./sql";

const json = (value: unknown): string => JSON.stringify(value ?? {});
const booleanValue = (value: unknown): boolean => value === true || value === 1 || value === "1";
const parseJson = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
};

type ArtifactInput = Omit<Artifact, "id" | "createdAt">;

export function businessConversionIdentity(businessSystemId: string, kind: string, summary: string, inputs: string, outputs: string): string {
  return createHash("sha256").update(JSON.stringify([businessSystemId, kind, summary, inputs, outputs])).digest("hex");
}

function mergedConversionStatus(current: BusinessConversion["status"], incoming: BusinessConversion["status"]): BusinessConversion["status"] {
  const rank: Record<BusinessConversion["status"], number> = { planned: 0, running: 1, failed: 2, completed: 3 };
  return rank[incoming] > rank[current] ? incoming : current;
}

function providerErrorText(error: unknown): string {
  if (error instanceof Error) {
    const detail = "detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail
      ? String(error.detail.reason)
      : "";
    return `${error.message} ${detail}`;
  }
  return String(error);
}

function isAlreadyApplied(error: unknown, kind: "column" | "index"): boolean {
  const message = providerErrorText(error);
  if (kind === "column") return /duplicate column|column .* already exists|duplicate field/i.test(message);
  return /duplicate key|duplicate.*index|already exists/i.test(message);
}

function splitSqlScript(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let quote: string | undefined;
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    const next = script[index + 1];
    if (quote) {
      if (character === quote) {
        if (next === quote) index += 1;
        else quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === ";") {
      const statement = script.slice(start, index).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
  }
  const tail = script.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * Promise-only business repository used by Bun.SQL providers.
 *
 * The legacy `SqliteStore` remains available to the station compatibility
 * path. This repository deliberately has no sync query, statement or
 * transaction surface. A database supplied here must implement
 * `AsyncStateDatabase`, so PostgreSQL, MySQL and SQLite use identical code.
 */
export class AsyncBusinessStore {
  readonly clock: Clock;
  readonly uuid: () => string;
  private readonly eventListeners = new Set<(event: Event) => void | Promise<void>>();
  private readonly transactionEvents: Event[][] = [];

  constructor(readonly db: AsyncStateDatabase, options: { clock?: Clock; uuid?: () => string } = {}) {
    this.clock = options.clock ?? new SystemClock();
    this.uuid = options.uuid ?? randomUuid;
  }

  static async open(db: AsyncStateDatabase, options: { clock?: Clock; uuid?: () => string } = {}): Promise<AsyncBusinessStore> {
    const store = new AsyncBusinessStore(db, options);
    await store.init();
    return store;
  }

  timestamp(): string { return this.clock.now().toISOString(); }
  onEvent(listener: (event: Event) => void | Promise<void>): () => void { this.eventListeners.add(listener); return () => this.eventListeners.delete(listener); }

  private async atomic<T>(work: (database: AsyncStateDatabase) => Promise<T>): Promise<T> {
    return this.db.transaction(async (database) => {
      const events: Event[] = [];
      this.transactionEvents.push(events);
      try {
        const value = await work(database);
        this.transactionEvents.pop();
        const parent = this.transactionEvents.at(-1);
        if (parent) parent.push(...events);
        else for (const event of events) this.notifyEvent(event);
        return value;
      } catch (error) {
        this.transactionEvents.pop();
        throw error;
      }
    });
  }

  private notifyEvent(event: Event): void {
    for (const listener of this.eventListeners) queueMicrotask(() => { void Promise.resolve(listener(event)).catch(() => {}); });
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS business_systems (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, status TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, business_system_id TEXT, name TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_sources (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL,
        repo_url TEXT, file_ref TEXT, local_folder TEXT, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_units (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT,
        kind TEXT NOT NULL, name TEXT NOT NULL, harness_runtime TEXT, model TEXT,
        machine_ref TEXT, status TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_id TEXT, kind TEXT NOT NULL,
        ref TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ingress_routes (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT NOT NULL,
        route TEXT NOT NULL, source_kind TEXT NOT NULL, target_line TEXT,
        auth_kind TEXT NOT NULL, secret_ref TEXT NOT NULL, auth_header TEXT,
        body_limit INTEGER NOT NULL DEFAULT 5242880, rate_limit INTEGER NOT NULL DEFAULT 60,
        replay_window_s INTEGER NOT NULL DEFAULT 300, enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(business_system_id, route)
      );
      CREATE TABLE IF NOT EXISTS ingress_requests (
        id TEXT PRIMARY KEY, route_id TEXT NOT NULL, business_system_id TEXT NOT NULL,
        project_id TEXT NOT NULL, external_id TEXT, idempotency_key TEXT,
        status TEXT NOT NULL, material_ref TEXT, run_id TEXT, content_type TEXT,
        body_digest TEXT, body_size INTEGER NOT NULL DEFAULT 0, error TEXT,
        received_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(route_id, idempotency_key), UNIQUE(route_id, external_id)
      );
      CREATE TABLE IF NOT EXISTS ingress_replays (
        route_id TEXT NOT NULL, nonce TEXT NOT NULL, observed_at TEXT NOT NULL,
        PRIMARY KEY(route_id, nonce)
      );
      CREATE INDEX IF NOT EXISTS async_ingress_system ON ingress_requests(business_system_id, received_at, id);
      CREATE TABLE IF NOT EXISTS artifact_file_grants (
        artifact_id TEXT NOT NULL, position INTEGER NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, position)
      );
      CREATE TABLE IF NOT EXISTS business_runs (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, status TEXT NOT NULL,
        trigger TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', external_id TEXT,
        idempotency_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(business_system_id, external_id), UNIQUE(business_system_id, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS unit_runs (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_id TEXT NOT NULL, status TEXT NOT NULL,
        session_id TEXT, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]', error TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(run_id, unit_id)
      );
      CREATE TABLE IF NOT EXISTS business_conversions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        status TEXT NOT NULL, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]', producer TEXT,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, identity_digest TEXT
      );
      CREATE TABLE IF NOT EXISTS secret_requests (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, vault_ref TEXT NOT NULL,
        status TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_talk_messages (
        id TEXT PRIMARY KEY, role TEXT NOT NULL, body TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS foreman_outbox (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, text TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, queued_at TEXT,
        claimed_at TEXT, started_at TEXT, last_event_at TEXT, completed_at TEXT,
        elapsed_ms INTEGER, business_status TEXT, business_reason TEXT,
        queue_seq INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_events (
        seq BIGINT PRIMARY KEY, id TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS business_sequences (
        name TEXT PRIMARY KEY, value BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS improvement_requests (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT, source_run_id TEXT,
        artifact_refs TEXT NOT NULL DEFAULT '[]', material_refs TEXT NOT NULL DEFAULT '[]', feedback TEXT NOT NULL,
        decision TEXT, target_run_id TEXT, status TEXT NOT NULL, created_by TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runtime_revisions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
        parent_revision_id TEXT, capabilities TEXT NOT NULL DEFAULT '{}', configuration TEXT NOT NULL DEFAULT '{}',
        patch_summary TEXT NOT NULL, patch_digest TEXT, created_by TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, activated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS runtime_control_requests (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
        revision_id TEXT, kind TEXT NOT NULL, scope TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL,
        created_by TEXT NOT NULL, created_at TEXT NOT NULL, applied_at TEXT
      );
      CREATE TABLE IF NOT EXISTS operator_foreman_signals (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_run_id TEXT NOT NULL, unit_id TEXT NOT NULL,
        business_system_id TEXT NOT NULL, project_id TEXT, kind TEXT NOT NULL, severity TEXT NOT NULL,
        summary TEXT NOT NULL, detail TEXT, required_resource TEXT, requested_action TEXT,
        refs TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL, requires_action INTEGER NOT NULL DEFAULT 1,
        dedupe_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, foreman_inbox_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS async_harness_profiles (
        id TEXT PRIMARY KEY, runtime TEXT NOT NULL, role TEXT NOT NULL, base_url TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL, mode TEXT NOT NULL, execution_mode TEXT, image TEXT, network TEXT,
        secret_ref TEXT, settings TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS delivery_webhooks (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT,
        target_url TEXT NOT NULL, event_types TEXT NOT NULL, secret_ref TEXT NOT NULL,
        auth_kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        max_attempts INTEGER NOT NULL DEFAULT 5, backoff_seconds INTEGER NOT NULL DEFAULT 30,
        timeout_seconds INTEGER NOT NULL DEFAULT 15, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, event_id TEXT NOT NULL,
        event_type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT,
        response_status INTEGER, response_summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(subscription_id, event_id)
      );
      CREATE INDEX IF NOT EXISTS foreman_outbox_queue ON foreman_outbox(status, queue_seq, id);
      CREATE INDEX IF NOT EXISTS async_improvement_system ON improvement_requests(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_revision_target ON runtime_revisions(business_system_id,target_kind,target_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_signal_system ON operator_foreman_signals(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_delivery_webhook_system ON delivery_webhooks(business_system_id,created_at,id);
      CREATE INDEX IF NOT EXISTS async_delivery_subscription ON deliveries(subscription_id,created_at,id);
    `;
    const schemaSql = this.dbDialect === "mysql"
      ? schema
        .replace(/\bTEXT\b/g, "LONGTEXT")
        .replace(/\b(id|business_system_id|project_id|route_id|external_id|idempotency_key|dedupe_key|unit_id|run_id|artifact_id|digest|identity_digest|source_key|legacy_id|message_id|target_id|revision_id|nonce|route|status|created_at|updated_at|received_at|queued_at|type|kind|name|target_kind|scope|role|runtime|business_status|event_id|subscription_id)\s+LONGTEXT\b/g, "$1 VARCHAR(255)")
        .replace(/VARCHAR\(255\)/g, "VARCHAR(128)")
        .replace(/\btrigger\s+LONGTEXT\b/g, "`trigger` LONGTEXT")
        .replace(/LONGTEXT NOT NULL DEFAULT '[^']*'/g, "LONGTEXT NOT NULL")
        .replace(/CREATE INDEX IF NOT EXISTS /g, "CREATE INDEX ")
      : schema;
    for (const statement of splitSqlScript(schemaSql)) {
      try {
        await this.db.exec(statement);
      } catch (error) {
        // MySQL has no portable CREATE INDEX IF NOT EXISTS syntax. The
        // schema is intentionally repeatable, so an existing index is a
        // successful migration outcome for that dialect.
        const message = error instanceof Error
          ? `${error.message} ${"detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail ? String(error.detail.reason) : ""}`
          : String(error);
        if (this.dbDialect !== "mysql" || !/^CREATE INDEX /i.test(statement) || !/duplicate|already exists/i.test(message)) throw error;
      }
    }
    const legacyColumnType = this.dbDialect === "mysql" ? "VARCHAR(128)" : "TEXT";
    for (const statement of [
      `ALTER TABLE business_runs ADD COLUMN external_id ${legacyColumnType}`,
      `ALTER TABLE business_runs ADD COLUMN idempotency_key ${legacyColumnType}`,
      `ALTER TABLE operator_foreman_signals ADD COLUMN dedupe_key ${legacyColumnType}`,
      `ALTER TABLE operator_foreman_signals ADD COLUMN foreman_inbox_id ${legacyColumnType}`,
      "ALTER TABLE operator_foreman_signals ADD COLUMN updated_at TEXT",
      `ALTER TABLE business_conversions ADD COLUMN identity_digest ${this.dbDialect === "mysql" ? "VARCHAR(128)" : "TEXT"}`,
      `ALTER TABLE foreman_outbox ADD COLUMN claim_token ${legacyColumnType}`,
    ]) {
      try { await this.db.exec(statement); }
      catch (error) {
        if (!isAlreadyApplied(error, "column")) throw error;
      }
    }
    // The signal wake-up columns were added after the initial async schema.
    // Backfill deterministic keys before adding the uniqueness boundary so an
    // upgraded local database remains replay-safe.
    const legacySignals = await this.db.query<{ id: string; run_id: string; unit_run_id: string; kind: string; summary: string; dedupe_key?: string; updated_at?: string; created_at: string }>(
      "SELECT id,run_id,unit_run_id,kind,summary,dedupe_key,updated_at,created_at FROM operator_foreman_signals",
    ).all();
    for (const row of legacySignals) {
      if (!row.dedupe_key) {
        const key = `${row.run_id}:${row.unit_run_id}:${row.kind}:${row.summary}:${row.id}`;
        await this.db.query("UPDATE operator_foreman_signals SET dedupe_key=?,updated_at=COALESCE(updated_at,?) WHERE id=?").run(key, row.created_at, row.id);
      } else if (!row.updated_at) {
        await this.db.query("UPDATE operator_foreman_signals SET updated_at=? WHERE id=?").run(row.created_at, row.id);
      }
    }
    const conversions = await this.db.query<{ id: string; business_system_id: string; kind: string; summary: string; inputs: string; outputs: string; identity_digest?: string | null }>(
      "SELECT id,business_system_id,kind,summary,inputs,outputs,identity_digest FROM business_conversions ORDER BY id",
    ).all();
    const seenConversions = new Map<string, string>();
    for (const row of conversions) {
      const identity = businessConversionIdentity(row.business_system_id, row.kind, row.summary, row.inputs, row.outputs);
      const duplicate = seenConversions.get(identity);
      if (duplicate && duplicate !== row.id) {
        await this.db.query("DELETE FROM business_conversions WHERE id=?").run(row.id);
        continue;
      }
      seenConversions.set(identity, row.id);
      if (row.identity_digest !== identity) await this.db.query("UPDATE business_conversions SET identity_digest=? WHERE id=?").run(identity, row.id);
    }
    try {
      const conversionIndex = "CREATE UNIQUE INDEX IF NOT EXISTS business_conversions_identity ON business_conversions(identity_digest)";
      await this.db.exec(this.dbDialect === "mysql" ? conversionIndex.replace(" IF NOT EXISTS", "") : conversionIndex);
    } catch (error) {
      if (!isAlreadyApplied(error, "index")) throw error;
    }
    try {
      const index = "CREATE UNIQUE INDEX IF NOT EXISTS async_signal_dedupe ON operator_foreman_signals(dedupe_key)";
      await this.db.exec(this.dbDialect === "mysql" ? index.replace(" IF NOT EXISTS", "") : index);
    } catch (error) {
      if (!isAlreadyApplied(error, "index")) throw error;
    }
    for (const statement of [
      "CREATE UNIQUE INDEX IF NOT EXISTS business_runs_external_id ON business_runs(business_system_id,external_id)",
      "CREATE UNIQUE INDEX IF NOT EXISTS business_runs_idempotency_key ON business_runs(business_system_id,idempotency_key)",
    ]) {
      try { await this.db.exec(this.dbDialect === "mysql" ? statement.replace(" IF NOT EXISTS", "") : statement); }
      catch (error) {
        if (!isAlreadyApplied(error, "index")) throw error;
      }
    }
    for (const name of ["business_events", "foreman_outbox"] as const) {
      await this.db.query(insertIgnore(this.dbDialect, "business_sequences", ["name", "value"], ["name"], ["?", "?"])).run(name, 0);
    }
  }

  private businessSystemFromRow(row: any): BusinessSystem {
    return { id: row.id, name: row.name, description: row.description ?? undefined, status: row.status,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private ingressRouteFromRow(row: any): IngressRoute {
    return { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id, route: row.route,
      sourceKind: row.source_kind, targetLine: row.target_line ?? undefined, authKind: row.auth_kind,
      secretRef: row.secret_ref, authHeader: row.auth_header ?? undefined, bodyLimit: Number(row.body_limit),
      rateLimit: Number(row.rate_limit), replayWindowSeconds: Number(row.replay_window_s), enabled: booleanValue(row.enabled),
      createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private ingressRequestFromRow(row: any): IngressRequest {
    return { id: row.id, routeId: row.route_id, businessSystemId: row.business_system_id, projectId: row.project_id,
      externalId: row.external_id ?? undefined, idempotencyKey: row.idempotency_key ?? undefined, status: row.status,
      materialRef: row.material_ref ?? undefined, runId: row.run_id ?? undefined, contentType: row.content_type ?? undefined,
      bodyDigest: row.body_digest ?? undefined, bodySize: Number(row.body_size ?? 0), error: row.error ?? undefined,
      receivedAt: row.received_at, updatedAt: row.updated_at };
  }

  private projectFromRow(row: any): Project {
    return { id: row.id, businessSystemId: row.business_system_id ?? undefined, name: row.name,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at,
      sources: [], secretRequests: [] };
  }

  private envelopeFromRow(row: any): ForemanEnvelope {
    return { id: row.id, messageId: row.message_id, text: row.text, status: row.status,
      createdAt: row.created_at, queuedAt: row.queued_at ?? undefined, claimedAt: row.claimed_at ?? undefined,
      startedAt: row.started_at ?? undefined, lastEventAt: row.last_event_at ?? undefined,
      completedAt: row.completed_at ?? undefined, elapsedMs: row.elapsed_ms ?? undefined,
      businessStatus: row.business_status ?? "not_started", businessReason: row.business_reason ?? undefined };
  }

  async listBusinessSystems(): Promise<BusinessSystem[]> {
    const rows = await this.db.query("SELECT * FROM business_systems ORDER BY created_at").all();
    return rows.map((row) => this.businessSystemFromRow(row));
  }

  async getBusinessSystem(id: string): Promise<BusinessSystem | undefined> {
    const row = await this.db.query("SELECT * FROM business_systems WHERE id=?").get(id);
    return row ? this.businessSystemFromRow(row) : undefined;
  }

  async updateBusinessSystemMetadata(id: string, metadata: Record<string, unknown>): Promise<BusinessSystem | undefined> {
    const current = await this.getBusinessSystem(id);
    if (!current) return undefined;
    const updatedAt = this.timestamp();
    const merged = { ...current.metadata, ...metadata };
    await this.db.query("UPDATE business_systems SET metadata=?,updated_at=? WHERE id=?").run(json(merged), updatedAt, id);
    return { ...current, metadata: merged, updatedAt };
  }

  async listBusinessSystemSummaries(): Promise<Array<Pick<BusinessSystem, "id" | "name" | "status"> & { description?: string }>> {
    const rows = await this.db.query("SELECT id,name,status,description FROM business_systems ORDER BY created_at").all();
    return rows.map((row: any) => ({ id: row.id, name: row.name, status: row.status, ...(row.description ? { description: row.description } : {}) }));
  }

  async countProjectsByBusinessSystem(): Promise<Map<string, number>> {
    const rows = await this.db.query<{ id: string; count: number }>("SELECT business_system_id AS id,COUNT(*) AS count FROM projects WHERE business_system_id IS NOT NULL GROUP BY business_system_id").all();
    return new Map(rows.map(({ id, count }) => [id, Number(count)]));
  }

  async createBusinessSystem(input: Partial<BusinessSystem> & { name: string }): Promise<BusinessSystem> {
    const timestamp = this.timestamp();
    const value: BusinessSystem = { id: input.id ?? this.uuid(), name: input.name,
      description: input.description, status: input.status ?? "active", metadata: input.metadata ?? {},
      createdAt: timestamp, updatedAt: timestamp };
    await this.db.query("INSERT INTO business_systems(id,name,description,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.name, value.description ?? null, value.status, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async listProjects(businessSystemId?: string): Promise<Project[]> {
    const statement = businessSystemId === undefined
      ? this.db.query("SELECT * FROM projects ORDER BY created_at,id")
      : this.db.query("SELECT * FROM projects WHERE business_system_id=? ORDER BY created_at,id");
    const rows = businessSystemId === undefined ? await statement.all() : await statement.all(businessSystemId);
    return rows.map((row) => this.projectFromRow(row));
  }

  async listProjectSources(projectId: string): Promise<ProjectSource[]> {
    const rows = await this.db.query("SELECT * FROM project_sources WHERE project_id=? ORDER BY created_at,id").all(projectId);
    return rows.map((row: any) => ({ id: row.id, projectId: row.project_id, kind: row.kind, repoUrl: row.repo_url ?? undefined,
      fileRef: row.file_ref ?? undefined, localFolder: row.local_folder ?? undefined, metadata: parseJson(row.metadata), createdAt: row.created_at }));
  }

  async transaction<T>(work: (database: AsyncStateDatabase) => Promise<T>): Promise<T> {
    return this.atomic(work);
  }

  async createProject(input: { id?: string; businessSystemId?: string; name: string; metadata?: Record<string, unknown> }): Promise<Project> {
    const timestamp = this.timestamp();
    const value: Project = { id: input.id ?? this.uuid(), businessSystemId: input.businessSystemId,
      name: input.name, metadata: input.metadata ?? {}, createdAt: timestamp, updatedAt: timestamp,
      sources: [], secretRequests: [] };
    await this.db.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId ?? null, value.name, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async getProject(id: string): Promise<Project | undefined> {
    const row = await this.db.query("SELECT * FROM projects WHERE id=?").get(id);
    return row ? this.projectFromRow(row) : undefined;
  }

  async listIngressRoutes(businessSystemId?: string): Promise<IngressRoute[]> {
    const rows = businessSystemId === undefined
      ? await this.db.query("SELECT * FROM ingress_routes ORDER BY business_system_id,route,id").all()
      : await this.db.query("SELECT * FROM ingress_routes WHERE business_system_id=? ORDER BY route,id").all(businessSystemId);
    return rows.map((row: any) => this.ingressRouteFromRow(row));
  }

  async getIngressRoute(id: string): Promise<IngressRoute | undefined> {
    const row = await this.db.query("SELECT * FROM ingress_routes WHERE id=?").get(id);
    return row ? this.ingressRouteFromRow(row as any) : undefined;
  }

  async countRecentIngress(routeId: string, cutoff: string): Promise<number> {
    const row = await this.db.query<{ count: number }>("SELECT COUNT(*) AS count FROM ingress_requests WHERE route_id=? AND received_at > ?").get(routeId, cutoff);
    return Number(row?.count ?? 0);
  }

  async createIngressRoute(input: Omit<IngressRoute, "id" | "createdAt" | "updatedAt">): Promise<IngressRoute> {
    const now = this.timestamp();
    const value: IngressRoute = { ...input, id: this.uuid(), createdAt: now, updatedAt: now };
    await this.db.query("INSERT INTO ingress_routes(id,business_system_id,project_id,route,source_kind,target_line,auth_kind,secret_ref,auth_header,body_limit,rate_limit,replay_window_s,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.projectId, value.route, value.sourceKind, value.targetLine ?? null, value.authKind, value.secretRef, value.authHeader ?? null, value.bodyLimit, value.rateLimit, value.replayWindowSeconds, value.enabled ? 1 : 0, now, now);
    return value;
  }

  async getIngressRouteByPath(route: string): Promise<IngressRoute | undefined> {
    const row = await this.db.query("SELECT * FROM ingress_routes WHERE route=? ORDER BY id LIMIT 1").get(route);
    return row ? this.ingressRouteFromRow(row) : undefined;
  }

  async findIngressRequest(routeId: string, idempotencyKey?: string, externalId?: string): Promise<IngressRequest | undefined> {
    if (!idempotencyKey && !externalId) return undefined;
    const row = idempotencyKey
      ? await this.db.query("SELECT * FROM ingress_requests WHERE route_id=? AND idempotency_key=?").get(routeId, idempotencyKey)
      : await this.db.query("SELECT * FROM ingress_requests WHERE route_id=? AND external_id=?").get(routeId, externalId);
    return row ? this.ingressRequestFromRow(row) : undefined;
  }

  async recordIngressReplay(routeId: string, nonce: string, observedAt = this.timestamp()): Promise<boolean> {
    const result = await this.db.query(insertIgnore(this.dbDialect, "ingress_replays", ["route_id", "nonce", "observed_at"], ["route_id", "nonce"])).run(routeId, nonce, observedAt);
    return Number(result.changes ?? 0) === 1;
  }

  async createIngressRequest(input: Omit<IngressRequest, "id" | "receivedAt" | "updatedAt">): Promise<IngressRequest> {
    const now = this.timestamp();
    const value: IngressRequest = { ...input, id: this.uuid(), receivedAt: now, updatedAt: now };
    await this.db.query("INSERT INTO ingress_requests(id,route_id,business_system_id,project_id,external_id,idempotency_key,status,material_ref,run_id,content_type,body_digest,body_size,error,received_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.routeId, value.businessSystemId, value.projectId, value.externalId ?? null, value.idempotencyKey ?? null, value.status, value.materialRef ?? null, value.runId ?? null, value.contentType ?? null, value.bodyDigest ?? null, value.bodySize, value.error ?? null, now, now);
    return value;
  }

  async getIngressRequest(id: string): Promise<IngressRequest | undefined> {
    const row = await this.db.query("SELECT * FROM ingress_requests WHERE id=?").get(id);
    return row ? this.ingressRequestFromRow(row) : undefined;
  }

  async listIngressRequests(businessSystemId?: string, limit = 100): Promise<IngressRequest[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = businessSystemId === undefined
      ? await this.db.query("SELECT * FROM ingress_requests ORDER BY received_at DESC,id DESC LIMIT ?").all(bounded)
      : await this.db.query("SELECT * FROM ingress_requests WHERE business_system_id=? ORDER BY received_at DESC,id DESC LIMIT ?").all(businessSystemId, bounded);
    return rows.map((row: any) => this.ingressRequestFromRow(row));
  }

  async updateIngressRequest(id: string, patch: Partial<IngressRequest>): Promise<IngressRequest | undefined> {
    const current = await this.getIngressRequest(id);
    if (!current) return undefined;
    const value: IngressRequest = { ...current, ...patch, updatedAt: this.timestamp() };
    await this.db.query("UPDATE ingress_requests SET status=?,material_ref=?,run_id=?,body_digest=?,body_size=?,error=?,updated_at=? WHERE id=?")
      .run(value.status, value.materialRef ?? null, value.runId ?? null, value.bodyDigest ?? null, value.bodySize, value.error ?? null, value.updatedAt, id);
    return this.getIngressRequest(id);
  }

  async createIntake(input: { name: string; businessSystemId?: string; repoUrl?: string; localFolder?: string; fileRef?: string; fileRefs?: string[] }): Promise<Project> {
    return this.atomic(async (transaction) => {
      const timestamp = this.timestamp();
      const project: Project = { id: this.uuid(), businessSystemId: input.businessSystemId, name: input.name, metadata: {}, createdAt: timestamp, updatedAt: timestamp, sources: [], secretRequests: [] };
      await transaction.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(project.id, project.businessSystemId ?? null, project.name, "{}", timestamp, timestamp);
      const sources = input.repoUrl ? [{ kind: "repo_url", repoUrl: input.repoUrl }] : input.localFolder ? [{ kind: "local_folder", localFolder: input.localFolder }] : (input.fileRefs?.length ? input.fileRefs : input.fileRef ? [input.fileRef] : []).map((fileRef) => ({ kind: "uploaded_file", fileRef }));
      for (const source of sources) {
        const id = this.uuid();
        await transaction.query("INSERT INTO project_sources(id,project_id,kind,repo_url,file_ref,local_folder,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, project.id, source.kind, "repoUrl" in source ? source.repoUrl : null, "fileRef" in source ? source.fileRef : null, "localFolder" in source ? source.localFolder : null, "{}", timestamp);
        project.sources.push({ id, projectId: project.id, kind: source.kind as ProjectSource["kind"], ...("repoUrl" in source ? { repoUrl: source.repoUrl } : {}), ...( "fileRef" in source ? { fileRef: source.fileRef } : {}), ...( "localFolder" in source ? { localFolder: source.localFolder } : {}), metadata: {}, createdAt: timestamp });
      }
      return project;
    });
  }

  async createBusinessUnit(input: Omit<BusinessUnit, "createdAt" | "updatedAt">): Promise<BusinessUnit> {
    const timestamp = this.timestamp();
    const value: BusinessUnit = { ...input, createdAt: timestamp, updatedAt: timestamp };
    await this.db.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,harness_runtime,model,machine_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.projectId ?? null, value.kind, value.name, value.harnessRuntime ?? null,
        value.model ?? null, value.machineRef ?? null, value.status, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async listBusinessUnits(businessSystemId: string): Promise<BusinessUnit[]> {
    const rows = await this.db.query("SELECT * FROM business_units WHERE business_system_id=? ORDER BY kind,created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined,
      kind: row.kind, name: row.name, harnessRuntime: row.harness_runtime ?? undefined, model: row.model ?? undefined,
      machineRef: row.machine_ref ?? undefined, status: row.status, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async getBusinessUnit(id: string): Promise<BusinessUnit | undefined> {
    const row = await this.db.query("SELECT * FROM business_units WHERE id=?").get(id) as any;
    return row ? {
      id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined,
      kind: row.kind, name: row.name, harnessRuntime: row.harness_runtime ?? undefined,
      model: row.model ?? undefined, machineRef: row.machine_ref ?? undefined, status: row.status,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at,
    } : undefined;
  }

  private async createArtifactInTransaction(transaction: AsyncStateDatabase, input: ArtifactInput): Promise<Artifact> {
    const existing = await transaction.query("SELECT * FROM artifacts WHERE project_id=? AND ref=? ORDER BY created_at,id LIMIT 1").get(input.projectId, input.ref) as any;
    if (existing) {
      return { ...parseJson(existing.metadata), id: existing.id, projectId: existing.project_id, sourceId: existing.source_id ?? undefined,
        kind: existing.kind, ref: existing.ref, createdAt: existing.created_at } as Artifact;
    }
    const value: Artifact = { ...input, id: this.uuid(), createdAt: this.timestamp() };
    await transaction.query("INSERT INTO artifacts(id,project_id,source_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.projectId, value.sourceId ?? null, value.kind, value.ref, json(value), value.createdAt);
    await this.appendEventWith(transaction, value.recordType === "material" ? "material.created" : "artifact.created", {
      artifactId: value.id, projectId: value.projectId, recordType: value.recordType, kind: value.kind, ref: value.ref,
      summary: value.summary, files: value.files ?? [], inputs: value.inputs ?? [], outputs: value.outputs ?? [], lineage: value.lineage ?? [],
    });
    return value;
  }

  async createArtifact(input: ArtifactInput): Promise<Artifact> {
    return this.atomic((transaction) => this.createArtifactInTransaction(transaction, input));
  }

  async listArtifacts(projectId: string): Promise<Artifact[]> {
    const rows = await this.db.query("SELECT * FROM artifacts WHERE project_id=? ORDER BY created_at,id").all(projectId);
    return rows.map((row: any) => ({ ...parseJson(row.metadata), id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined,
      kind: row.kind, ref: row.ref, createdAt: row.created_at } as Artifact));
  }

  async listBusinessSystemArtifacts(businessSystemId: string): Promise<Artifact[]> {
    const rows = await this.db.query("SELECT artifacts.* FROM artifacts JOIN projects ON projects.id=artifacts.project_id WHERE projects.business_system_id=? ORDER BY artifacts.created_at,artifacts.id").all(businessSystemId);
    return rows.map((row: any) => ({ ...parseJson(row.metadata), id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined, kind: row.kind, ref: row.ref, createdAt: row.created_at } as Artifact));
  }

  async updateArtifactMetadata(id: string, patch: Record<string, unknown>): Promise<Artifact | undefined> {
    const row = await this.db.query("SELECT * FROM artifacts WHERE id=?").get(id) as any;
    if (!row) return undefined;
    const metadata = { ...parseJson(row.metadata), ...patch };
    await this.db.query("UPDATE artifacts SET metadata=? WHERE id=?").run(json(metadata), id);
    return { ...metadata, id: row.id, projectId: row.project_id, sourceId: row.source_id ?? undefined, kind: row.kind, ref: row.ref, createdAt: row.created_at } as Artifact;
  }

  async registerArtifactFiles(artifactId: string, files: ReadonlyArray<{ position: number; digest: string; size: number }>): Promise<void> {
    await this.atomic(async (transaction) => {
      for (const file of files) {
        await transaction.query("DELETE FROM artifact_file_grants WHERE artifact_id=? AND position=?").run(artifactId, file.position);
        await transaction.query("INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,?,?,?)").run(artifactId, file.position, file.digest, file.size);
      }
    });
  }

  async artifactFileGrants(artifactIds: readonly string[]): Promise<Array<{ artifactId: string; position: number; digest: string; size: number }>> {
    if (!artifactIds.length) return [];
    const inClause = buildInClause(artifactIds);
    const rows = await this.db.query(`SELECT artifact_id,position,digest,size FROM artifact_file_grants WHERE artifact_id IN (${inClause.sql}) ORDER BY artifact_id,position`).all(...inClause.params);
    return rows.map((row: any) => ({ artifactId: row.artifact_id, position: Number(row.position), digest: row.digest, size: Number(row.size) }));
  }

  async findBusinessRun(input: { businessSystemId: string; externalId?: string; idempotencyKey?: string }): Promise<BusinessRun | undefined> {
    const row = input.idempotencyKey
      ? await this.db.query("SELECT * FROM business_runs WHERE business_system_id=? AND idempotency_key=?").get(input.businessSystemId, input.idempotencyKey)
      : input.externalId
      ? await this.db.query("SELECT * FROM business_runs WHERE business_system_id=? AND external_id=?").get(input.businessSystemId, input.externalId)
      : null;
    return row ? this.businessRunFromRow(row) : undefined;
  }

  async createBusinessRunResult(input: { businessSystemId: string; trigger?: string; metadata?: Record<string, unknown>; externalId?: string; idempotencyKey?: string; inputs?: string[] }): Promise<{ run: BusinessRun; duplicate: boolean }> {
    const externalId = input.externalId?.trim() || undefined;
    const idempotencyKey = input.idempotencyKey?.trim() || undefined;
    const existingByExternal = externalId ? await this.findBusinessRun({ businessSystemId: input.businessSystemId, externalId }) : undefined;
    const existingByIdempotency = idempotencyKey ? await this.findBusinessRun({ businessSystemId: input.businessSystemId, idempotencyKey }) : undefined;
    if (existingByExternal && existingByIdempotency && existingByExternal.id !== existingByIdempotency.id) throw new Error("external_id and idempotency_key address different business runs");
    const existing = existingByIdempotency ?? existingByExternal;
    if (existing) return { run: existing, duplicate: true };
    const timestamp = this.timestamp();
    const units = await this.listBusinessUnits(input.businessSystemId);
    const system = await this.getBusinessSystem(input.businessSystemId);
    const graph = system?.metadata?.graph && typeof system.metadata.graph === "object" ? system.metadata.graph as Record<string, unknown> : undefined;
    const graphNodes = Array.isArray(graph?.nodes)
      ? new Set(graph.nodes.flatMap((node) => node && typeof node === "object" && typeof (node as Record<string, unknown>).id === "string" ? [String((node as Record<string, unknown>).id)] : []))
      : undefined;
    const executionUnits = units.filter((item) => item.status !== "archived" && (!graphNodes || graphNodes.has(item.id)));
    const graphTargets = new Set(Array.isArray(graph?.edges)
      ? graph.edges.flatMap((edge) => edge && typeof edge === "object" && typeof (edge as Record<string, unknown>).target === "string" && typeof (edge as Record<string, unknown>).source === "string" ? [String((edge as Record<string, unknown>).target)] : [])
      : []);
    const value: BusinessRun = { id: this.uuid(), businessSystemId: input.businessSystemId, status: executionUnits.length ? "queued" : "failed",
      externalId, idempotencyKey, trigger: input.trigger ?? "manual", metadata: input.metadata ?? {}, createdAt: timestamp, updatedAt: timestamp };
    try {
      await this.atomic(async (transaction) => {
        await transaction.query(`INSERT INTO business_runs(id,business_system_id,status,${this.triggerColumn},metadata,external_id,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(value.id, value.businessSystemId, value.status, value.trigger, json(value.metadata), value.externalId ?? null, value.idempotencyKey ?? null, timestamp, timestamp);
        for (const unit of executionUnits) {
          await transaction.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,inputs,outputs,error,created_at,updated_at) VALUES (?,?,?,'queued',NULL,?,'[]',NULL,?,?)")
            .run(this.uuid(), value.id, unit.id, json(graphTargets.has(unit.id) ? [] : (input.inputs ?? [])), timestamp, timestamp);
        }
        await this.appendEventWith(transaction, "run.created", {
          runId: value.id, businessSystemId: value.businessSystemId, externalId: value.externalId, idempotencyKey: value.idempotencyKey,
          status: value.status, trigger: value.trigger,
        });
      });
      return { run: value, duplicate: false };
    } catch (error) {
      if (externalId || idempotencyKey) {
        const duplicate = await this.findBusinessRun({ businessSystemId: input.businessSystemId, externalId, idempotencyKey });
        if (duplicate) return { run: duplicate, duplicate: true };
      }
      throw error;
    }
  }

  async createBusinessRun(input: { businessSystemId: string; trigger?: string; metadata?: Record<string, unknown>; externalId?: string; idempotencyKey?: string }): Promise<BusinessRun> {
    return (await this.createBusinessRunResult(input)).run;
  }

  private businessRunFromRow(row: any): BusinessRun {
    return { id: row.id, businessSystemId: row.business_system_id, externalId: row.external_id ?? undefined,
      idempotencyKey: row.idempotency_key ?? undefined, status: row.status, trigger: row.trigger,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  async listBusinessRuns(businessSystemId: string): Promise<BusinessRun[]> {
    const rows = await this.db.query("SELECT * FROM business_runs WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, externalId: row.external_id ?? undefined, idempotencyKey: row.idempotency_key ?? undefined, status: row.status, trigger: row.trigger,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async createUnitRun(input: { runId: string; unitId: string; inputs?: string[] }): Promise<UnitRun> {
    const timestamp = this.timestamp();
    const value: UnitRun = { id: this.uuid(), runId: input.runId, unitId: input.unitId, status: "queued", inputs: input.inputs ?? [], outputs: [], createdAt: timestamp, updatedAt: timestamp };
    await this.db.query(insertIgnore(this.dbDialect, "unit_runs", ["id", "run_id", "unit_id", "status", "session_id", "inputs", "outputs", "error", "created_at", "updated_at"], ["run_id", "unit_id"], ["?", "?", "?", "'queued'", "NULL", "?", "'[]'", "NULL", "?", "?"])).run(value.id, value.runId, value.unitId, json(value.inputs), timestamp, timestamp);
    return (await this.listUnitRuns(value.runId)).find((item) => item.unitId === value.unitId) ?? value;
  }

  async listUnitRuns(runId: string): Promise<UnitRun[]> {
    const rows = await this.db.query("SELECT * FROM unit_runs WHERE run_id=? ORDER BY created_at,id").all(runId);
    return rows.map((row: any) => ({ id: row.id, runId: row.run_id, unitId: row.unit_id, status: row.status, sessionId: row.session_id ?? undefined, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), error: row.error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async getUnitRun(runId: string, id: string): Promise<UnitRun | undefined> {
    const row = await this.db.query("SELECT * FROM unit_runs WHERE run_id=? AND id=?").get(runId, id) as any;
    return row ? { id: row.id, runId: row.run_id, unitId: row.unit_id, status: row.status, sessionId: row.session_id ?? undefined, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), error: row.error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  async setUnitRunInputs(id: string, inputs: string[]): Promise<boolean> {
    const result = await this.db.query("UPDATE unit_runs SET inputs=?,updated_at=? WHERE id=? AND status IN ('queued','waiting_resources')")
      .run(json(inputs), this.timestamp(), id);
    return Boolean(result.changes);
  }

  /** Atomically claims one queued unit for an async worker. */
  async claimUnitRun(runId: string, unitId: string, sessionId: string): Promise<UnitRun | undefined> {
    const at = this.timestamp();
    const result = await this.db.query("UPDATE unit_runs SET status='running',session_id=?,updated_at=? WHERE run_id=? AND unit_id=? AND status IN ('queued','waiting_resources')")
      .run(sessionId, at, runId, unitId);
    if (!result.changes) return undefined;
    await this.db.query("UPDATE business_units SET status='running',updated_at=? WHERE id=?").run(at, unitId);
    return (await this.listUnitRuns(runId)).find((item) => item.unitId === unitId);
  }

  async recoverStaleUnitRuns(cutoff: string): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<{ id: string; run_id: string }>(
        "SELECT id,run_id FROM unit_runs WHERE status='running' AND updated_at < ?",
      ).all(cutoff);
      if (!rows.length) return [];
      await transaction.query("UPDATE unit_runs SET status='queued',session_id=NULL,error='worker-stale-recovered',updated_at=? WHERE status='running' AND updated_at < ?")
        .run(this.timestamp(), cutoff);
      for (const row of rows) await this.appendEventWith(transaction, "run.unit.recovered", { runId: row.run_id, unitRunId: row.id, reason: "WORKER_STALE_RECOVERED" });
      const runIds = [...new Set(rows.map((row) => row.run_id))];
      for (const runId of runIds) {
        await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status='running'").run(this.timestamp(), runId);
      }
      return rows.map((row) => row.id);
    });
  }

  async noteUnitSession(id: string, sessionId: string): Promise<void> {
    await this.db.query("UPDATE unit_runs SET session_id=?,updated_at=? WHERE id=?").run(sessionId, this.timestamp(), id);
  }

  async getBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const row = await this.db.query("SELECT * FROM business_runs WHERE id=?").get(id) as any;
    return row ? this.businessRunFromRow(row) : undefined;
  }

  async updateBusinessRunMetadata(id: string, patch: Record<string, unknown>): Promise<BusinessRun | undefined> {
    const current = await this.getBusinessRun(id);
    if (!current) return undefined;
    const updatedAt = this.timestamp();
    const metadata = { ...current.metadata, ...patch };
    await this.db.query("UPDATE business_runs SET metadata=?,updated_at=? WHERE id=?").run(json(metadata), updatedAt, id);
    return { ...current, metadata, updatedAt };
  }

  async createBusinessConversion(input: Omit<BusinessConversion, "id" | "createdAt" | "updatedAt">): Promise<BusinessConversion> {
    const timestamp = this.timestamp();
    const value: BusinessConversion = { ...input, id: this.uuid(), createdAt: timestamp, updatedAt: timestamp };
    const inputJson = json(value.inputs);
    const outputJson = json(value.outputs);
    const identityDigest = businessConversionIdentity(value.businessSystemId, value.kind, value.summary, inputJson, outputJson);
    let result = value;
    await this.atomic(async (transaction) => {
      const existing = await transaction.query<any>("SELECT * FROM business_conversions WHERE identity_digest=?").get(identityDigest);
      if (existing) {
        const status = mergedConversionStatus(existing.status, value.status);
        const metadata = { ...parseJson(existing.metadata), ...(value.metadata ?? {}) };
        const producer = value.producer ?? (existing.producer ? parseJson(existing.producer) : undefined);
        const updatedAt = this.timestamp();
        if (status !== existing.status || producer || Object.keys(value.metadata ?? {}).length) {
          await transaction.query("UPDATE business_conversions SET status=?,producer=?,metadata=?,updated_at=? WHERE id=?")
            .run(status, producer ? json(producer) : null, json(metadata), updatedAt, existing.id);
        }
        result = { id: existing.id, businessSystemId: existing.business_system_id, kind: existing.kind, summary: existing.summary, status,
          inputs: JSON.parse(existing.inputs), outputs: JSON.parse(existing.outputs), producer, metadata, createdAt: existing.created_at, updatedAt };
        if (status === "completed" && existing.status !== "completed") await this.appendEventWith(transaction, "conversion.completed", { conversionId: result.id, businessSystemId: result.businessSystemId, kind: result.kind, summary: result.summary, inputs: result.inputs, outputs: result.outputs });
        return;
      }
      await transaction.query("INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,identity_digest,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(value.id, value.businessSystemId, value.kind, value.summary, value.status, inputJson, outputJson, identityDigest, value.producer ? json(value.producer) : null, json(value.metadata), timestamp, timestamp);
      if (value.status === "completed") await this.appendEventWith(transaction, "conversion.completed", { conversionId: value.id, businessSystemId: value.businessSystemId, kind: value.kind, summary: value.summary, inputs: value.inputs, outputs: value.outputs });
    });
    return result;
  }

  async listBusinessConversions(businessSystemId: string): Promise<BusinessConversion[]> {
    const rows = await this.db.query("SELECT * FROM business_conversions WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, kind: row.kind, summary: row.summary, status: row.status, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), producer: row.producer ? JSON.parse(row.producer) : undefined, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async createSecretRequest(input: { projectId: string; name: string; vaultRef: string; metadata?: Record<string, unknown> }): Promise<SecretRequest> {
    const timestamp = this.timestamp();
    const value: SecretRequest = { id: this.uuid(), projectId: input.projectId, name: input.name, vaultRef: input.vaultRef,
      status: "requested", metadata: input.metadata ?? {}, createdAt: timestamp, updatedAt: timestamp };
    await this.db.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(value.id, value.projectId, value.name, value.vaultRef, value.status, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async listSecretRequests(projectId?: string): Promise<SecretRequest[]> {
    const rows = projectId === undefined
      ? await this.db.query("SELECT * FROM secret_requests ORDER BY created_at,id").all()
      : await this.db.query("SELECT * FROM secret_requests WHERE project_id=? ORDER BY created_at,id").all(projectId);
    return rows.map((row: any) => ({ id: row.id, projectId: row.project_id, name: row.name, vaultRef: row.vault_ref,
      status: row.status, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async getSecretRequest(id: string): Promise<SecretRequest | undefined> {
    const rows = await this.db.query("SELECT * FROM secret_requests WHERE id=?").all(id);
    const row = rows[0] as any;
    return row ? { id: row.id, projectId: row.project_id, name: row.name, vaultRef: row.vault_ref, status: row.status, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  async markSecretAvailable(id: string): Promise<SecretRequest | undefined> {
    const timestamp = this.timestamp();
    const result = await this.db.query("UPDATE secret_requests SET status='available',updated_at=? WHERE id=? AND status='requested'").run(timestamp, id);
    const value = await this.getSecretRequest(id);
    if (result.changes && value) await this.appendEvent("secret.available", { id: value.id, projectId: value.projectId, name: value.name, status: value.status });
    return value;
  }

  async setSecretStatus(id: string, status: SecretRequestStatus): Promise<SecretRequest | undefined> {
    const timestamp = this.timestamp();
    await this.db.query("UPDATE secret_requests SET status=?,updated_at=? WHERE id=?").run(status, timestamp, id);
    const result = await this.getSecretRequest(id);
    if (result) await this.appendEvent(`secret.${status}`, { id: result.id, projectId: result.projectId, name: result.name, status: result.status });
    return result;
  }

  async addTalkMessage(input: { role?: string; body: string; metadata?: Record<string, unknown> }): Promise<TalkMessage> {
    const value: TalkMessage = { id: this.uuid(), role: input.role ?? "user", body: input.body,
      metadata: input.metadata ?? {}, createdAt: this.timestamp() };
    await this.db.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
      .run(value.id, value.role, value.body, json(value.metadata), value.createdAt);
    return value;
  }

  async listTalkMessages(limit?: number): Promise<TalkMessage[]> {
    const rows = limit === undefined
      ? await this.db.query("SELECT * FROM business_talk_messages ORDER BY created_at,id").all()
      : (await this.db.query("SELECT * FROM business_talk_messages ORDER BY created_at DESC,id DESC LIMIT ?").all(limit)).reverse();
    return rows.map((row: any) => ({ id: row.id, role: row.role, body: row.body, metadata: parseJson(row.metadata), createdAt: row.created_at }));
  }

  async enqueueForemanTalk(input: { role?: string; body: string; metadata?: Record<string, unknown> }, improvement?: { businessSystemId: string; projectId?: string; sourceRunId?: string; artifactRefs?: string[]; materialRefs?: string[]; feedback: string; createdBy?: string }): Promise<{ message: TalkMessage; envelope: ForemanEnvelope; events: Event[] }> {
    return this.atomic(async (transaction) => {
      if (improvement) {
        const now = this.timestamp();
        await transaction.query("INSERT INTO improvement_requests(id,business_system_id,project_id,source_run_id,artifact_refs,material_refs,feedback,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
          .run(this.uuid(), improvement.businessSystemId, improvement.projectId ?? null, improvement.sourceRunId ?? null, json(improvement.artifactRefs ?? []), json(improvement.materialRefs ?? []), improvement.feedback, "requested", improvement.createdBy ?? "user", now, now);
      }
      const message: TalkMessage = { id: this.uuid(), role: input.role ?? "user", body: input.body,
        metadata: input.metadata ?? {}, createdAt: this.timestamp() };
      await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
        .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const next = await this.nextSequence(transaction, "foreman_outbox");
      const envelope: ForemanEnvelope = { id: this.uuid(), messageId: message.id, text: message.body, status: "queued",
        createdAt: message.createdAt, queuedAt: message.createdAt, businessStatus: "not_started" };
      await transaction.query("INSERT INTO foreman_outbox(id,message_id,text,status,created_at,queued_at,business_status,queue_seq) VALUES (?,?,?,?,?,?,?,?)")
        .run(envelope.id, envelope.messageId, envelope.text, envelope.status, envelope.createdAt, envelope.queuedAt, envelope.businessStatus, next);
      message.metadata = { ...message.metadata, inbox_id: envelope.id };
      await transaction.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json(message.metadata), message.id);
      const events = [
        await this.appendEventWith(transaction, "talk.message.created", message),
        await this.appendEventWith(transaction, "foreman.message.queued", envelope),
      ];
      return { message, envelope, events };
    });
  }

  private async appendEventWith(db: AsyncStateDatabase, type: string, data: unknown): Promise<Event> {
    const event: Event = { id: this.uuid(), seq: 0, type, data, createdAt: this.timestamp() };
    const next = await this.nextSequence(db, "business_events");
    await db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)").run(next, event.id, type, json(data), event.createdAt);
    event.seq = next;
    const current = this.transactionEvents.at(-1);
    if (current) current.push(event);
    else this.notifyEvent(event);
    return event;
  }

  /** Allocate a sequence under the provider transaction without MAX()+1 races. */
  private async nextSequence(db: AsyncStateDatabase, name: "business_events" | "foreman_outbox"): Promise<number> {
    await db.query("UPDATE business_sequences SET value=value+1 WHERE name=?").run(name);
    const row = await db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name=?").get(name);
    if (!row) throw new Error(`business sequence is not initialized: ${name}`);
    return Number(row.value);
  }

  async appendEvent(type: string, data: unknown): Promise<Event> { return this.atomic((db) => this.appendEventWith(db, type, data)); }

  /** Append an event inside a caller-owned transaction. Platform imports use
   * this to keep imported records and their audit events atomic. */
  async appendEventInTransaction(database: AsyncStateDatabase, type: string, data: unknown): Promise<Event> {
    return this.appendEventWith(database, type, data);
  }

  async listForemanInbox(limit = 50): Promise<ForemanEnvelope[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = await this.db.query("SELECT * FROM foreman_outbox WHERE status IN ('queued','claimed') ORDER BY queue_seq,id LIMIT ?").all(bounded);
    return rows.map((row) => this.envelopeFromRow(row));
  }

  async getForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    const row = await this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id);
    return row ? this.envelopeFromRow(row) : undefined;
  }

  async recoverStaleForemanClaims(cutoff: string): Promise<string[]> {
    return this.atomic(async (transaction) => {
      const rows = await transaction.query<{ id: string; message_id: string }>(
        "SELECT id,message_id FROM foreman_outbox WHERE status='claimed' AND claimed_at IS NOT NULL AND claimed_at < ?",
      ).all(cutoff);
      if (!rows.length) return [];
      const at = this.timestamp();
      await transaction.query("UPDATE foreman_outbox SET status='queued',claim_token=NULL,claimed_at=NULL,last_event_at=?,business_status='not_started',business_reason='worker-stale-recovered' WHERE status='claimed' AND claimed_at IS NOT NULL AND claimed_at < ?")
        .run(at, cutoff);
      for (const row of rows) await this.appendEventWith(transaction, "foreman.message.requeued", { id: row.id, messageId: row.message_id, reason: "STALE_CLAIM_RECOVERED" });
      return rows.map((row) => row.id);
    });
  }

  async claimForemanMessage(id: string, claimToken = this.uuid()): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    const result = await this.db.query("UPDATE foreman_outbox SET status='claimed',claim_token=?,claimed_at=?,started_at=COALESCE(started_at,?),last_event_at=?,business_status='in_progress' WHERE id=? AND status='queued'").run(claimToken, at, at, at, id);
    if (!result.changes) return undefined;
    const value = await this.getForemanMessage(id);
    if (value) await this.appendEvent("foreman.message.claimed", { id: value.id, messageId: value.messageId, status: value.status, claimedAt: value.claimedAt });
    return value;
  }

  async completeForemanMessage(id: string, claimToken?: string): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    const predicate = claimToken ? "id=? AND status='claimed' AND claim_token=?" : "id=? AND status IN ('queued','claimed')";
    const params = claimToken ? [at, at, id, claimToken] : [at, at, id];
    const changed = await this.db.query(`UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,business_status='no_change' WHERE ${predicate}`).run(...params);
    const value = await this.getForemanMessage(id);
    if (changed.changes && value) await this.appendEvent("foreman.message.completed", { id: value.id, messageId: value.messageId, status: value.status });
    return value;
  }

  async replyForemanMessage(id: string, body: string, metadata: Record<string, unknown> = {}, claimToken?: string): Promise<{ message: TalkMessage; envelope: ForemanEnvelope } | undefined> {
    return this.atomic(async (transaction) => {
      const current = await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(id) as any;
      if (!current || !["queued", "claimed"].includes(String(current.status)) || (claimToken && current.claim_token !== claimToken)) return undefined;
      const message: TalkMessage = { id: this.uuid(), role: "foreman", body, metadata: { ...metadata, inbox_id: id }, createdAt: this.timestamp() };
      await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
        .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const at = message.createdAt;
      const predicate = claimToken ? "id=? AND status='claimed' AND claim_token=?" : "id=? AND status IN ('queued','claimed')";
      const params = claimToken ? [at, at, id, claimToken] : [at, at, id];
      await transaction.query(`UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,business_status='applied' WHERE ${predicate}`)
        .run(...params);
      const envelopeRow = await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(id) as any;
      await this.appendEventWith(transaction, "talk.message.created", message);
      await this.appendEventWith(transaction, "foreman.message.completed", { id, messageId: message.id });
      return { message, envelope: this.envelopeFromRow(envelopeRow) };
    });
  }

  async cancelForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    const changed = await this.db.query("UPDATE foreman_outbox SET status='cancelled',completed_at=?,last_event_at=?,business_status='failed',business_reason=? WHERE id=? AND status IN ('queued','claimed')")
      .run(at, at, "cancelled by control plane", id);
    const value = await this.getForemanMessage(id);
    if (changed.changes && value) await this.appendEvent("foreman.message.cancelled", { id: value.id, messageId: value.messageId, status: value.status });
    return value;
  }

  async authorizeBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const at = this.timestamp();
    await this.db.query("UPDATE business_runs SET status=CASE WHEN status='queued' THEN 'running' ELSE status END,updated_at=? WHERE id=? AND status IN ('queued','running')").run(at, id);
    return this.getBusinessRun(id);
  }

  async cancelBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const at = this.timestamp();
    await this.atomic(async (transaction) => {
      await transaction.query("UPDATE business_runs SET status='cancelled',updated_at=? WHERE id=? AND status NOT IN ('completed','failed','cancelled')").run(at, id);
      await transaction.query("UPDATE unit_runs SET status='cancelled',error='run-cancelled',updated_at=? WHERE run_id=? AND status IN ('queued','running','waiting_resources')").run(at, id);
      await this.appendEventWith(transaction, "business.run.cancelled", { runId: id });
    });
    return this.getBusinessRun(id);
  }

  async retryBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const at = this.timestamp();
    await this.atomic(async (transaction) => {
      await transaction.query("UPDATE unit_runs SET status='queued',session_id=NULL,outputs='[]',error=NULL,updated_at=? WHERE run_id=? AND status IN ('failed','blocked','cancelled','waiting_resources')").run(at, id);
      await transaction.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status IN ('failed','cancelled')").run(at, id);
      await this.appendEventWith(transaction, "business.run.retried", { runId: id });
    });
    return this.getBusinessRun(id);
  }

  async completeUnitRun(id: string, status: string, outputs: string[] = [], error?: string, expectedSessionId?: string, artifacts: ArtifactInput[] = []): Promise<UnitRun | undefined> {
    const at = this.timestamp();
    if (!["completed", "failed", "blocked", "waiting_resources", "cancelled"].includes(status)) return undefined;
    return this.atomic(async (transaction) => {
      const row = await transaction.query("SELECT * FROM unit_runs WHERE id=?").get(id) as any;
      if (!row) return undefined;
      if (expectedSessionId && row.session_id !== expectedSessionId) return undefined;
      if (!["queued", "running", "waiting_resources"].includes(String(row.status))) return undefined;
      const committedArtifacts = status === "completed" ? artifacts : [];
      for (const artifact of committedArtifacts) await this.createArtifactInTransaction(transaction, artifact);
      const committedOutputs = status === "completed"
        ? [...new Set([...outputs, ...committedArtifacts.map((artifact) => artifact.ref)])]
        : outputs;
      const updated = await transaction.query("UPDATE unit_runs SET status=?,outputs=?,error=?,updated_at=? WHERE id=? AND status IN ('queued','running','waiting_resources') AND (? IS NULL OR session_id=?)")
        .run(status, json(committedOutputs), error ?? null, at, id, expectedSessionId ?? null, expectedSessionId ?? null);
      if (!updated.changes) return undefined;
      const unitStatus = status === "completed" ? "ready" : status === "failed" || status === "blocked" ? "blocked" : status === "cancelled" ? "pending" : "ready";
      await transaction.query("UPDATE business_units SET status=?,updated_at=? WHERE id=?").run(unitStatus, at, row.unit_id);
      const unitRows = await transaction.query<{ status: string }>("SELECT status FROM unit_runs WHERE run_id=?").all(row.run_id);
      const runStatus = unitRows.some((item) => item.status === "failed" || item.status === "blocked")
        ? "failed"
        : unitRows.length > 0 && unitRows.every((item) => item.status === "completed")
        ? "completed"
        : "running";
      await transaction.query("UPDATE business_runs SET status=?,updated_at=? WHERE id=? AND status NOT IN ('cancelled','completed')").run(runStatus, at, row.run_id);
      const value = { id: row.id, runId: row.run_id, unitId: row.unit_id, status, sessionId: row.session_id ?? undefined, inputs: JSON.parse(row.inputs), outputs: JSON.parse(json(committedOutputs)), error: error ?? undefined, createdAt: row.created_at, updatedAt: at } as UnitRun;
      await this.appendEventWith(transaction, runStatus === "completed" ? "run.completed" : runStatus === "failed" ? "run.failed" : "run.unit.completed", {
        runId: row.run_id, unitRunId: value.id, unitId: value.unitId, status: value.status, outputs: value.outputs, error: value.error,
      });
      return value;
    });
  }

  async failForemanMessage(id: string, reason: string, claimToken?: string): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    const predicate = claimToken ? "id=? AND status='claimed' AND claim_token=?" : "id=? AND status IN ('queued','claimed')";
    const params = claimToken ? [at, at, reason, id, claimToken] : [at, at, reason, id];
    await this.db.query(`UPDATE foreman_outbox SET status='failed',completed_at=?,last_event_at=?,business_status='failed',business_reason=? WHERE ${predicate}`)
      .run(...params);
    await this.appendEvent("foreman.message.failed", { id, reason });
    return this.getForemanMessage(id);
  }

  async recordOperatorSignal(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await this.recordOperatorSignalAndWake(input);
    return result.signal;
  }

  async recordOperatorSignalAndWake(input: Record<string, unknown>): Promise<{ signal: Record<string, unknown>; envelope?: ForemanEnvelope; duplicate: boolean }> {
    return this.atomic(async (transaction) => {
      const dedupeKey = String(input.dedupeKey ?? input.dedupe_key ?? `${input.runId ?? input.run_id}:${input.unitRunId ?? input.unit_run_id}:${input.kind ?? "question"}:${input.summary ?? ""}`);
      const existing = await transaction.query("SELECT * FROM operator_foreman_signals WHERE dedupe_key=?").get(dedupeKey) as any;
      if (existing) {
        const signal = this.operatorSignalRow(existing);
        const envelope = existing.foreman_inbox_id ? await transaction.query("SELECT * FROM foreman_outbox WHERE id=?").get(existing.foreman_inbox_id).then((row) => row ? this.envelopeFromRow(row) : undefined) : undefined;
        return { signal, envelope, duplicate: true };
      }
    const value = {
      id: typeof input.id === "string" ? input.id : this.uuid(), runId: String(input.runId ?? input.run_id ?? ""), unitRunId: String(input.unitRunId ?? input.unit_run_id ?? ""),
      unitId: String(input.unitId ?? input.unit_id ?? ""), businessSystemId: String(input.businessSystemId ?? input.business_system_id ?? ""),
      projectId: typeof (input.projectId ?? input.project_id) === "string" ? String(input.projectId ?? input.project_id) : undefined,
      kind: String(input.kind ?? "question"), severity: String(input.severity ?? "blocking"), summary: String(input.summary ?? ""),
      detail: typeof input.detail === "string" ? input.detail : undefined, requiredResource: typeof (input.requiredResource ?? input.required_resource) === "string" ? String(input.requiredResource ?? input.required_resource) : undefined,
      requestedAction: typeof (input.requestedAction ?? input.requested_action) === "string" ? String(input.requestedAction ?? input.requested_action) : undefined,
      refs: Array.isArray(input.refs) ? input.refs.filter((item): item is string => typeof item === "string") : [], source: String(input.source ?? "harness"), requiresAction: input.requiresAction !== false && input.requires_action !== false,
      dedupeKey, status: "queued", createdAt: this.timestamp(), updatedAt: this.timestamp(),
    };
      await transaction.query("UPDATE unit_runs SET status='waiting_resources',error=?,updated_at=? WHERE id=? AND run_id=? AND status='running'")
        .run(value.summary, value.updatedAt, value.unitRunId, value.runId);
      await transaction.query("INSERT INTO operator_foreman_signals(id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,detail,required_resource,requested_action,refs,source,requires_action,dedupe_key,status,foreman_inbox_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(value.id, value.runId, value.unitRunId, value.unitId, value.businessSystemId, value.projectId ?? null, value.kind, value.severity, value.summary, value.detail ?? null, value.requiredResource ?? null, value.requestedAction ?? null, json(value.refs), value.source, value.requiresAction ? 1 : 0, value.dedupeKey, value.status, null, value.createdAt, value.updatedAt);
      const message: TalkMessage = { id: this.uuid(), role: "operator", body: value.summary, metadata: { source: "operator", signal_id: value.id, signal_kind: value.kind, run_id: value.runId, unit_run_id: value.unitRunId, business_system_id: value.businessSystemId, project_id: value.projectId, refs: value.refs, detail: value.detail, required_resource: value.requiredResource, requested_action: value.requestedAction, requires_action: value.requiresAction }, createdAt: value.createdAt };
      await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)").run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const queueSeq = await this.nextSequence(transaction, "foreman_outbox");
      const envelope: ForemanEnvelope = { id: this.uuid(), messageId: message.id, text: message.body, status: "queued", createdAt: message.createdAt, queuedAt: message.createdAt, businessStatus: "not_started" };
      await transaction.query("INSERT INTO foreman_outbox(id,message_id,text,status,created_at,queued_at,business_status,queue_seq) VALUES (?,?,?,?,?,?,?,?)").run(envelope.id, envelope.messageId, envelope.text, envelope.status, envelope.createdAt, envelope.queuedAt, envelope.businessStatus, queueSeq);
      message.metadata = { ...message.metadata, inbox_id: envelope.id };
      await transaction.query("UPDATE business_talk_messages SET metadata=? WHERE id=?").run(json(message.metadata), message.id);
      await transaction.query("UPDATE operator_foreman_signals SET foreman_inbox_id=?,updated_at=? WHERE id=?").run(envelope.id, value.updatedAt, value.id);
      await this.appendEventWith(transaction, "operator.signal.created", { ...value, foremanInboxId: envelope.id });
      await this.appendEventWith(transaction, "talk.message.created", message);
      await this.appendEventWith(transaction, "foreman.message.queued", envelope);
      return { signal: { ...value, foremanInboxId: envelope.id }, envelope, duplicate: false };
    });
  }

  private operatorSignalRow(row: any): Record<string, unknown> {
    return { id: row.id, runId: row.run_id, unitRunId: row.unit_run_id, unitId: row.unit_id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, kind: row.kind, severity: row.severity, summary: row.summary, detail: row.detail ?? undefined, requiredResource: row.required_resource ?? undefined, requestedAction: row.requested_action ?? undefined, refs: JSON.parse(row.refs || "[]"), source: row.source, requiresAction: booleanValue(row.requires_action), dedupeKey: row.dedupe_key, foremanInboxId: row.foreman_inbox_id ?? undefined, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  async listOperatorSignals(businessSystemId?: string): Promise<Array<Record<string, unknown>>> {
    const rows = businessSystemId === undefined
      ? await this.db.query("SELECT * FROM operator_foreman_signals ORDER BY created_at,id").all()
      : await this.db.query("SELECT * FROM operator_foreman_signals WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => this.operatorSignalRow(row));
  }

  async createImprovement(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const now = this.timestamp();
    const value = { id: this.uuid(), businessSystemId: String(input.businessSystemId ?? input.business_system_id), projectId: typeof (input.projectId ?? input.project_id) === "string" ? String(input.projectId ?? input.project_id) : undefined, sourceRunId: typeof (input.sourceRunId ?? input.source_run_id) === "string" ? String(input.sourceRunId ?? input.source_run_id) : undefined, artifactRefs: Array.isArray(input.artifactRefs ?? input.artifact_refs) ? (input.artifactRefs ?? input.artifact_refs) as string[] : [], materialRefs: Array.isArray(input.materialRefs ?? input.material_refs) ? (input.materialRefs ?? input.material_refs) as string[] : [], feedback: String(input.feedback ?? ""), decision: undefined, targetRunId: undefined, status: "requested", createdBy: String(input.createdBy ?? input.created_by ?? "user"), createdAt: now, updatedAt: now };
    await this.db.query("INSERT INTO improvement_requests(id,business_system_id,project_id,source_run_id,artifact_refs,material_refs,feedback,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.projectId ?? null, value.sourceRunId ?? null, json(value.artifactRefs), json(value.materialRefs), value.feedback, value.status, value.createdBy, now, now);
    await this.appendEvent("business.improvement.created", value);
    return value;
  }

  async listImprovements(businessSystemId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query("SELECT * FROM improvement_requests WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, sourceRunId: row.source_run_id ?? undefined, artifactRefs: JSON.parse(row.artifact_refs || "[]"), materialRefs: JSON.parse(row.material_refs || "[]"), feedback: row.feedback, decision: row.decision ?? undefined, targetRunId: row.target_run_id ?? undefined, status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async updateImprovement(id: string, patch: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const now = this.timestamp();
    await this.db.query("UPDATE improvement_requests SET decision=COALESCE(?,decision),target_run_id=COALESCE(?,target_run_id),status=COALESCE(?,status),updated_at=? WHERE id=?")
      .run(typeof patch.decision === "string" ? patch.decision : null, typeof (patch.targetRunId ?? patch.target_run_id) === "string" ? String(patch.targetRunId ?? patch.target_run_id) : null, typeof patch.status === "string" ? patch.status : null, now, id);
    const rows = await this.db.query("SELECT * FROM improvement_requests WHERE id=?").all(id);
    const row: any = rows[0];
    return row ? { id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, sourceRunId: row.source_run_id ?? undefined, artifactRefs: JSON.parse(row.artifact_refs || "[]"), materialRefs: JSON.parse(row.material_refs || "[]"), feedback: row.feedback, decision: row.decision ?? undefined, targetRunId: row.target_run_id ?? undefined, status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  async createRevision(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const now = this.timestamp();
    const value = { id: this.uuid(), businessSystemId: String(input.businessSystemId ?? input.business_system_id), targetKind: String(input.targetKind ?? input.target_kind), targetId: String(input.targetId ?? input.target_id), parentRevisionId: typeof (input.parentRevisionId ?? input.parent_revision_id) === "string" ? String(input.parentRevisionId ?? input.parent_revision_id) : undefined, capabilities: input.capabilities && typeof input.capabilities === "object" ? input.capabilities : {}, configuration: input.configuration && typeof input.configuration === "object" ? input.configuration : {}, patchSummary: String(input.patchSummary ?? input.patch_summary ?? ""), patchDigest: typeof (input.patchDigest ?? input.patch_digest) === "string" ? String(input.patchDigest ?? input.patch_digest) : undefined, createdBy: String(input.createdBy ?? input.created_by ?? "foreman"), status: input.activate === false ? "draft" : "active", createdAt: now, activatedAt: input.activate === false ? undefined : now };
    await this.atomic(async (transaction) => {
      if (value.status === "active") await transaction.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active'").run(value.businessSystemId, value.targetKind, value.targetId);
      await transaction.query("INSERT INTO runtime_revisions(id,business_system_id,target_kind,target_id,parent_revision_id,capabilities,configuration,patch_summary,patch_digest,created_by,status,created_at,activated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(value.id, value.businessSystemId, value.targetKind, value.targetId, value.parentRevisionId ?? null, json(value.capabilities), json(value.configuration), value.patchSummary, value.patchDigest ?? null, value.createdBy, value.status, value.createdAt, value.activatedAt ?? null);
    });
    await this.appendEvent("runtime.revision.created", value);
    return value;
  }

  async listRevisions(businessSystemId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query("SELECT * FROM runtime_revisions WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id, parentRevisionId: row.parent_revision_id ?? undefined, capabilities: parseJson(row.capabilities), configuration: parseJson(row.configuration), patchSummary: row.patch_summary, patchDigest: row.patch_digest ?? undefined, createdBy: row.created_by, status: row.status, createdAt: row.created_at, activatedAt: row.activated_at ?? undefined }));
  }

  async createControl(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const now = this.timestamp();
    const value = { id: this.uuid(), businessSystemId: String(input.businessSystemId ?? input.business_system_id), targetKind: String(input.targetKind ?? input.target_kind), targetId: String(input.targetId ?? input.target_id), revisionId: typeof (input.revisionId ?? input.revision_id) === "string" ? String(input.revisionId ?? input.revision_id) : undefined, kind: String(input.kind), scope: String(input.scope ?? "queued"), reason: String(input.reason ?? "Foreman runtime control"), status: "requested", createdBy: String(input.createdBy ?? input.created_by ?? "foreman"), createdAt: now };
    await this.db.query("INSERT INTO runtime_control_requests(id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.targetKind, value.targetId, value.revisionId ?? null, value.kind, value.scope, value.reason, value.status, value.createdBy, now);
    await this.appendEvent("runtime.control.created", value);
    return value;
  }

  async listControls(businessSystemId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query("SELECT * FROM runtime_control_requests WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id, revisionId: row.revision_id ?? undefined, kind: row.kind, scope: row.scope, reason: row.reason, status: row.status, createdBy: row.created_by, createdAt: row.created_at, appliedAt: row.applied_at ?? undefined }));
  }

  async applyControl(id: string): Promise<Record<string, unknown> | undefined> {
    const now = this.timestamp();
    await this.db.query("UPDATE runtime_control_requests SET status='applied',applied_at=? WHERE id=? AND status='requested'").run(now, id);
    const rows = await this.db.query("SELECT * FROM runtime_control_requests WHERE id=?").all(id);
    const row: any = rows[0];
    return row ? { id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id, revisionId: row.revision_id ?? undefined, kind: row.kind, scope: row.scope, reason: row.reason, status: row.status, createdBy: row.created_by, createdAt: row.created_at, appliedAt: row.applied_at ?? undefined } : undefined;
  }

  async listHarnessProfiles(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query("SELECT * FROM async_harness_profiles ORDER BY role,runtime,id").all();
    return rows.map((row: any) => ({ id: row.id, runtime: row.runtime, role: row.role, base_url: row.base_url, model: row.model, mode: row.mode, execution_mode: row.execution_mode ?? undefined, image: row.image ?? undefined, network: row.network ?? undefined, api_key_configured: Boolean(row.secret_ref), ...parseJson(row.settings), updated_at: row.updated_at }));
  }

  async getHarnessProfileSecretRef(id: string): Promise<string | undefined> {
    const row = await this.db.query("SELECT secret_ref FROM async_harness_profiles WHERE id=?").get(id) as { secret_ref?: string } | undefined;
    return row?.secret_ref || undefined;
  }

  async saveHarnessProfile(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const runtime = String(input.runtime);
    const role = String(input.role);
    const id = typeof input.id === "string" ? input.id : `${role}:${runtime}`;
    const updatedAt = this.timestamp();
    const existing = await this.db.query<{ secret_ref?: string }>("SELECT secret_ref FROM async_harness_profiles WHERE id=?").get(id);
    const secretRef = typeof input.secret_ref === "string" ? input.secret_ref : existing?.secret_ref ?? null;
    const settings = { ...input };
    delete settings.runtime; delete settings.role; delete settings.base_url; delete settings.model; delete settings.mode; delete settings.execution_mode; delete settings.image; delete settings.network; delete settings.secret_ref;
    await this.db.query(upsert(this.dbDialect, "async_harness_profiles", ["id", "runtime", "role", "base_url", "model", "mode", "execution_mode", "image", "network", "secret_ref", "settings", "updated_at"], ["id"], ["runtime", "role", "base_url", "model", "mode", "execution_mode", "image", "network", "secret_ref", "settings", "updated_at"]))
      .run(id, runtime, role, String(input.base_url ?? ""), String(input.model ?? ""), String(input.mode ?? "session"), typeof input.execution_mode === "string" ? input.execution_mode : null, typeof input.image === "string" && input.image ? input.image : null, typeof input.network === "string" ? input.network : null, secretRef, json(settings), updatedAt);
    return (await this.listHarnessProfiles()).find((profile) => profile.id === id) ?? { id, runtime, role, updated_at: updatedAt };
  }

  /** Persists the official Harness session cursor without exposing it in the web profile. */
  async saveHarnessProfileSession(id: string, sessionId: string): Promise<void> {
    if (!sessionId.trim()) return;
    const row = await this.db.query<{ settings?: string }>("SELECT settings FROM async_harness_profiles WHERE id=?").get(id);
    if (!row) return;
    const settings = { ...parseJson(row.settings), foreman_session_id: sessionId };
    await this.db.query("UPDATE async_harness_profiles SET settings=?,updated_at=? WHERE id=?")
      .run(json(settings), this.timestamp(), id);
  }

  async markHarnessVerification(id: string, state: string, reason?: string): Promise<Record<string, unknown> | undefined> {
    const row = await this.db.query<{ settings?: string }>("SELECT settings FROM async_harness_profiles WHERE id=?").get(id);
    if (!row) return undefined;
    const settings = { ...parseJson(row.settings), verification: { state, reason, checkedAt: this.timestamp() } };
    await this.db.query("UPDATE async_harness_profiles SET settings=?,updated_at=? WHERE id=?")
      .run(json(settings), this.timestamp(), id);
    return (await this.listHarnessProfiles()).find((profile) => profile.id === id);
  }

  async ensureDeliverySchema(): Promise<void> {
    await this.db.exec("CREATE TABLE IF NOT EXISTS delivery_webhooks (id TEXT PRIMARY KEY,business_system_id TEXT NOT NULL,project_id TEXT,target_url TEXT NOT NULL,event_types TEXT NOT NULL,secret_ref TEXT NOT NULL,auth_kind TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,max_attempts INTEGER NOT NULL DEFAULT 5,backoff_seconds INTEGER NOT NULL DEFAULT 30,timeout_seconds INTEGER NOT NULL DEFAULT 15,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)");
    await this.db.exec("CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY,subscription_id TEXT NOT NULL,event_id TEXT NOT NULL,event_type TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,last_error TEXT,response_status INTEGER,response_summary TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(subscription_id,event_id))");
  }

  async createDeliveryWebhook(input: Record<string, unknown>): Promise<void> {
    await this.db.query("INSERT INTO delivery_webhooks(id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,enabled,max_attempts,backoff_seconds,timeout_seconds,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(String(input.id), String(input.businessSystemId), input.projectId ?? null, String(input.targetUrl), String(input.eventTypes), String(input.secretRef), String(input.authKind), input.enabled ? 1 : 0, Number(input.maxAttempts), Number(input.backoffSeconds), Number(input.timeoutSeconds), String(input.createdAt), String(input.updatedAt));
  }

  async listDeliveryWebhooks(businessSystemId: string): Promise<Array<Record<string, unknown>>> {
    return this.db.query("SELECT * FROM delivery_webhooks WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
  }

  async getDeliveryWebhook(id: string): Promise<Record<string, unknown> | undefined> {
    return await this.db.query("SELECT * FROM delivery_webhooks WHERE id=?").get(id) as Record<string, unknown> | undefined;
  }

  async updateDeliveryWebhook(id: string, input: Record<string, unknown>): Promise<void> {
    await this.db.query("UPDATE delivery_webhooks SET target_url=?,event_types=?,secret_ref=?,auth_kind=?,enabled=?,max_attempts=?,backoff_seconds=?,timeout_seconds=?,updated_at=? WHERE id=?")
      .run(String(input.targetUrl), String(input.eventTypes), String(input.secretRef), String(input.authKind), input.enabled ? 1 : 0, Number(input.maxAttempts), Number(input.backoffSeconds), Number(input.timeoutSeconds), String(input.updatedAt), id);
  }

  async deleteDeliveryWebhook(id: string): Promise<boolean> {
    return Boolean((await this.db.query("DELETE FROM delivery_webhooks WHERE id=?").run(id)).changes);
  }

  async listDeliveries(subscriptionId?: string): Promise<Array<Record<string, unknown>>> {
    return subscriptionId
      ? this.db.query("SELECT * FROM deliveries WHERE subscription_id=? ORDER BY created_at,id").all(subscriptionId)
      : this.db.query("SELECT * FROM deliveries ORDER BY created_at,id").all();
  }

  async listRecoverableDeliveries(): Promise<Array<Record<string, unknown>>> {
    return this.db.query("SELECT * FROM deliveries WHERE status='delivering' OR (status='queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)) ORDER BY created_at,id").all(this.timestamp());
  }

  async getDelivery(id: string): Promise<Record<string, unknown> | undefined> {
    return await this.db.query("SELECT * FROM deliveries WHERE id=?").get(id) as Record<string, unknown> | undefined;
  }

  async createDelivery(input: Record<string, unknown>): Promise<boolean> {
    try {
      await this.db.query("INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at) VALUES (?,?,?,?,?,'queued',0,?,?)")
        .run(String(input.id), String(input.subscriptionId), String(input.eventId), String(input.eventType), String(input.payload), String(input.createdAt), String(input.updatedAt));
      return true;
    } catch (error) {
      const message = error instanceof Error
        ? `${error.message} ${"detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail ? String(error.detail.reason) : ""}`
        : String(error);
      if (/duplicate|unique|already exists/i.test(message)) return false;
      throw error;
    }
  }

  async updateDelivery(id: string, input: Record<string, unknown>): Promise<void> {
    await this.db.query("UPDATE deliveries SET status=?,next_attempt_at=?,last_error=?,response_status=?,response_summary=?,updated_at=? WHERE id=?")
      .run(String(input.status), input.nextAttemptAt ?? null, input.lastError ?? null, input.responseStatus ?? null, input.responseSummary ?? null, String(input.updatedAt), id);
  }

  async markDeliveryQueued(id: string, updatedAt: string): Promise<void> {
    await this.db.query("UPDATE deliveries SET status='queued',updated_at=? WHERE id=?").run(updatedAt, id);
  }

  async markDeliveryDelivering(id: string, updatedAt: string): Promise<void> {
    await this.db.query("UPDATE deliveries SET status='delivering',attempts=attempts+1,updated_at=? WHERE id=?").run(updatedAt, id);
  }

  async markDeliveryDelivered(id: string, status: number, summary: string, updatedAt: string): Promise<void> {
    await this.db.query("UPDATE deliveries SET status='delivered',response_status=?,response_summary=?,updated_at=? WHERE id=?").run(status, summary, updatedAt, id);
  }

  async eventsAfter(seq = 0, limit = -1): Promise<Event[]> {
    const rows = limit < 0
      ? await this.db.query("SELECT * FROM business_events WHERE seq>? ORDER BY seq").all(seq)
      : await this.db.query("SELECT * FROM business_events WHERE seq>? ORDER BY seq LIMIT ?").all(seq, limit);
    return rows.map((row: any) => ({ id: row.id, seq: Number(row.seq), type: row.type, data: JSON.parse(row.data), createdAt: row.created_at }));
  }

  async close(): Promise<void> { await this.db.close(); }

  private get dbDialect(): "sqlite" | "postgres" | "mysql" {
    const dialect = this.db.dialect;
    return dialect === "postgres" || dialect === "mysql" ? dialect : "sqlite";
  }
  private get triggerColumn(): string { return this.dbDialect === "mysql" ? "`trigger`" : "trigger"; }
}

/** Opens the Promise-only business repository from the asynchronous provider registry. */
export async function openAsyncBusinessStore(storage: AsyncStorageProviders, options: { clock?: Clock; uuid?: () => string } = {}): Promise<AsyncBusinessStore> {
  const { AsyncProviderStateDatabase } = await import("./state-database");
  return AsyncBusinessStore.open(AsyncProviderStateDatabase.from(storage.state), options);
}
