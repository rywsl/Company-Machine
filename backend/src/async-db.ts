import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import type { Artifact, BusinessConversion, BusinessRun, BusinessSystem, BusinessUnit, Event, ForemanEnvelope, Project, ProjectSource, SecretRequest, TalkMessage, UnitRun } from "./models";
import type { AsyncStorageProviders } from "./storage-factory";
import type { AsyncStateDatabase } from "./state-database";

const json = (value: unknown): string => JSON.stringify(value ?? {});
const parseJson = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
};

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
      CREATE TABLE IF NOT EXISTS artifact_file_grants (
        artifact_id TEXT NOT NULL, position INTEGER NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, position)
      );
      CREATE TABLE IF NOT EXISTS business_runs (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, status TEXT NOT NULL,
        trigger TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS unit_runs (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, unit_id TEXT NOT NULL, status TEXT NOT NULL,
        session_id TEXT, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]', error TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(run_id, unit_id)
      );
      CREATE TABLE IF NOT EXISTS business_conversions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        status TEXT NOT NULL, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]', producer TEXT,
        metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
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
      CREATE INDEX IF NOT EXISTS foreman_outbox_queue ON foreman_outbox(status, queue_seq, id);
    `;
    for (const statement of splitSqlScript(schema)) await this.db.exec(statement);
  }

  private businessSystemFromRow(row: any): BusinessSystem {
    return { id: row.id, name: row.name, description: row.description ?? undefined, status: row.status,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at };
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

  async createIntake(input: { name: string; businessSystemId?: string; repoUrl?: string; localFolder?: string; fileRef?: string }): Promise<Project> {
    return this.db.transaction(async (transaction) => {
      const timestamp = this.timestamp();
      const project: Project = { id: this.uuid(), businessSystemId: input.businessSystemId, name: input.name, metadata: {}, createdAt: timestamp, updatedAt: timestamp, sources: [], secretRequests: [] };
      await transaction.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(project.id, project.businessSystemId ?? null, project.name, "{}", timestamp, timestamp);
      const source = input.repoUrl ? { kind: "repo_url", repoUrl: input.repoUrl } : input.localFolder ? { kind: "local_folder", localFolder: input.localFolder } : input.fileRef ? { kind: "uploaded_file", fileRef: input.fileRef } : undefined;
      if (source) {
        const id = this.uuid();
        await transaction.query("INSERT INTO project_sources(id,project_id,kind,repo_url,file_ref,local_folder,metadata,created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, project.id, source.kind, "repoUrl" in source ? source.repoUrl : null, "fileRef" in source ? source.fileRef : null, "localFolder" in source ? source.localFolder : null, "{}", timestamp);
        project.sources = [{ id, projectId: project.id, kind: source.kind as ProjectSource["kind"], ...("repoUrl" in source ? { repoUrl: source.repoUrl } : {}), ...( "fileRef" in source ? { fileRef: source.fileRef } : {}), ...( "localFolder" in source ? { localFolder: source.localFolder } : {}), metadata: {}, createdAt: timestamp }];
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

  async createArtifact(input: Omit<Artifact, "id" | "createdAt">): Promise<Artifact> {
    const value: Artifact = { ...input, id: this.uuid(), createdAt: this.timestamp() };
    await this.db.query("INSERT INTO artifacts(id,project_id,source_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.projectId, value.sourceId ?? null, value.kind, value.ref, json(value), value.createdAt);
    return value;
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
    await this.db.transaction(async (transaction) => {
      for (const file of files) {
        await transaction.query("DELETE FROM artifact_file_grants WHERE artifact_id=? AND position=?").run(artifactId, file.position);
        await transaction.query("INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,?,?,?)").run(artifactId, file.position, file.digest, file.size);
      }
    });
  }

  async artifactFileGrants(artifactIds: readonly string[]): Promise<Array<{ artifactId: string; position: number; digest: string; size: number }>> {
    if (!artifactIds.length) return [];
    const rows = await this.db.query(`SELECT artifact_id,position,digest,size FROM artifact_file_grants WHERE artifact_id IN (${artifactIds.map(() => "?").join(",")}) ORDER BY artifact_id,position`).all(...artifactIds);
    return rows.map((row: any) => ({ artifactId: row.artifact_id, position: Number(row.position), digest: row.digest, size: Number(row.size) }));
  }

  async createBusinessRun(input: { businessSystemId: string; trigger?: string; metadata?: Record<string, unknown> }): Promise<BusinessRun> {
    const timestamp = this.timestamp();
    const value: BusinessRun = { id: this.uuid(), businessSystemId: input.businessSystemId, status: "queued",
      trigger: input.trigger ?? "manual", metadata: input.metadata ?? {}, createdAt: timestamp, updatedAt: timestamp };
    await this.db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(value.id, value.businessSystemId, value.status, value.trigger, json(value.metadata), timestamp, timestamp);
    return value;
  }

  async listBusinessRuns(businessSystemId: string): Promise<BusinessRun[]> {
    const rows = await this.db.query("SELECT * FROM business_runs WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId);
    return rows.map((row: any) => ({ id: row.id, businessSystemId: row.business_system_id, status: row.status, trigger: row.trigger,
      metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async createUnitRun(input: { runId: string; unitId: string; inputs?: string[] }): Promise<UnitRun> {
    const timestamp = this.timestamp();
    const value: UnitRun = { id: this.uuid(), runId: input.runId, unitId: input.unitId, status: "queued", inputs: input.inputs ?? [], outputs: [], createdAt: timestamp, updatedAt: timestamp };
    await this.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,inputs,outputs,error,created_at,updated_at) VALUES (?,?,?,'queued',NULL,?,'[]',NULL,?,?)").run(value.id, value.runId, value.unitId, json(value.inputs), timestamp, timestamp);
    return value;
  }

  async listUnitRuns(runId: string): Promise<UnitRun[]> {
    const rows = await this.db.query("SELECT * FROM unit_runs WHERE run_id=? ORDER BY created_at,id").all(runId);
    return rows.map((row: any) => ({ id: row.id, runId: row.run_id, unitId: row.unit_id, status: row.status, sessionId: row.session_id ?? undefined, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), error: row.error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at }));
  }

  async getUnitRun(runId: string, id: string): Promise<UnitRun | undefined> {
    const row = await this.db.query("SELECT * FROM unit_runs WHERE run_id=? AND id=?").get(runId, id) as any;
    return row ? { id: row.id, runId: row.run_id, unitId: row.unit_id, status: row.status, sessionId: row.session_id ?? undefined, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), error: row.error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  async completeUnitRun(id: string, status: UnitRun["status"], outputs: string[] = [], error?: string): Promise<UnitRun | undefined> {
    const timestamp = this.timestamp();
    await this.db.query("UPDATE unit_runs SET status=?,outputs=?,error=?,updated_at=? WHERE id=?").run(status, json(outputs), error ?? null, timestamp, id);
    const row = await this.db.query("SELECT * FROM unit_runs WHERE id=?").get(id) as any;
    return row ? { id: row.id, runId: row.run_id, unitId: row.unit_id, status: row.status, sessionId: row.session_id ?? undefined, inputs: JSON.parse(row.inputs), outputs: JSON.parse(row.outputs), error: row.error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  async getBusinessRun(id: string): Promise<BusinessRun | undefined> {
    const row = await this.db.query("SELECT * FROM business_runs WHERE id=?").get(id) as any;
    return row ? { id: row.id, businessSystemId: row.business_system_id, status: row.status, trigger: row.trigger, metadata: parseJson(row.metadata), createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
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
    await this.db.query("INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,producer,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(value.id, value.businessSystemId, value.kind, value.summary, value.status, json(value.inputs), json(value.outputs), value.producer ? json(value.producer) : null, json(value.metadata), timestamp, timestamp);
    return value;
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
    await this.db.query("UPDATE secret_requests SET status='available',updated_at=? WHERE id=? AND status='requested'").run(timestamp, id);
    return this.getSecretRequest(id);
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

  async enqueueForemanTalk(input: { role?: string; body: string; metadata?: Record<string, unknown> }): Promise<{ message: TalkMessage; envelope: ForemanEnvelope; events: Event[] }> {
    return this.db.transaction(async (transaction) => {
      const message: TalkMessage = { id: this.uuid(), role: input.role ?? "user", body: input.body,
        metadata: input.metadata ?? {}, createdAt: this.timestamp() };
      await transaction.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)")
        .run(message.id, message.role, message.body, json(message.metadata), message.createdAt);
      const next = Number((await transaction.query<{ next: number }>("SELECT COALESCE(MAX(queue_seq),0)+1 AS next FROM foreman_outbox").get())?.next ?? 1);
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
    const next = Number((await db.query<{ seq: number }>("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM business_events").get())?.seq ?? 1);
    await db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)").run(next, event.id, type, json(data), event.createdAt);
    event.seq = next;
    return event;
  }

  async appendEvent(type: string, data: unknown): Promise<Event> { return this.db.transaction((db) => this.appendEventWith(db, type, data)); }

  async listForemanInbox(limit = 50): Promise<ForemanEnvelope[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = await this.db.query("SELECT * FROM foreman_outbox WHERE status IN ('queued','claimed') ORDER BY queue_seq,id LIMIT ?").all(bounded);
    return rows.map((row) => this.envelopeFromRow(row));
  }

  async getForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    const row = await this.db.query("SELECT * FROM foreman_outbox WHERE id=?").get(id);
    return row ? this.envelopeFromRow(row) : undefined;
  }

  async claimForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    const result = await this.db.query("UPDATE foreman_outbox SET status='claimed',claimed_at=?,started_at=COALESCE(started_at,?),last_event_at=?,business_status='in_progress' WHERE id=? AND status='queued'").run(at, at, at, id);
    if (!result.changes) return undefined;
    return this.getForemanMessage(id);
  }

  async completeForemanMessage(id: string): Promise<ForemanEnvelope | undefined> {
    const at = this.timestamp();
    await this.db.query("UPDATE foreman_outbox SET status='done',completed_at=?,last_event_at=?,business_status='no_change' WHERE id=? AND status IN ('queued','claimed')").run(at, at, id);
    return this.getForemanMessage(id);
  }

  async eventsAfter(seq = 0, limit = -1): Promise<Event[]> {
    const rows = limit < 0
      ? await this.db.query("SELECT * FROM business_events WHERE seq>? ORDER BY seq").all(seq)
      : await this.db.query("SELECT * FROM business_events WHERE seq>? ORDER BY seq LIMIT ?").all(seq, limit);
    return rows.map((row: any) => ({ id: row.id, seq: Number(row.seq), type: row.type, data: JSON.parse(row.data), createdAt: row.created_at }));
  }

  async close(): Promise<void> { await this.db.close(); }
}

/** Opens the Promise-only business repository from the asynchronous provider registry. */
export async function openAsyncBusinessStore(storage: AsyncStorageProviders, options: { clock?: Clock; uuid?: () => string } = {}): Promise<AsyncBusinessStore> {
  const { AsyncProviderStateDatabase } = await import("./state-database");
  return AsyncBusinessStore.open(AsyncProviderStateDatabase.from(storage.state), options);
}
