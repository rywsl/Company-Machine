import { createHash } from "node:crypto";
import type { SqliteStore } from "./db";
import { randomUuid } from "./legacy/foundation";

export type RuntimeTargetKind = "machine" | "operator";
export type RuntimeRevisionStatus = "draft" | "active" | "superseded" | "rolled_back";
export type RuntimeControlKind = "patch" | "restart";
export type RuntimeControlScope = "future" | "queued" | "running";

export interface OperatorSandboxGrant {
  runAs?: "sandbox" | "root";
  uid?: number;
  gid?: number;
  linuxCapabilities?: string[];
  noNewPrivileges?: boolean;
  readOnly?: boolean;
  writableMounts?: Array<{ sourceRef: string; target: string }>;
  sourceWrite?: boolean;
  mcpTools?: string[];
  services?: string[];
  network?: "none" | "egress" | "bridge";
}

const grantKey = /^[a-z][a-z0-9._/-]{0,127}$/i;
const capabilityName = /^[A-Z][A-Z0-9_]{0,63}$/;
const containerPath = /^\/(?!\/|(?:proc|sys|dev)(?:\/|$))[A-Za-z0-9._/-]{1,255}$/;

function stringList(value: unknown, pattern: RegExp, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) throw new Error(`PERMISSION_REQUEST_INVALID:${field}`);
  const result = value.map((item) => {
    if (typeof item !== "string" || !pattern.test(item)) throw new Error(`PERMISSION_REQUEST_INVALID:${field}`);
    return item;
  });
  if (new Set(result).size !== result.length) throw new Error(`PERMISSION_REQUEST_INVALID:${field}`);
  return result;
}

export function validateOperatorSandboxGrant(value: unknown): OperatorSandboxGrant {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("PERMISSION_REQUEST_INVALID:grant");
  const raw = value as Record<string, unknown>;
  const allowed = new Set(["runAs", "run_as", "uid", "gid", "linuxCapabilities", "linux_capabilities", "noNewPrivileges", "no_new_privileges", "readOnly", "read_only", "writableMounts", "writable_mounts", "sourceWrite", "source_write", "mcpTools", "mcp_tools", "services", "network"]);
  if (Object.keys(raw).some((key) => !allowed.has(key))) throw new Error("PERMISSION_REQUEST_INVALID:field");
  const input: Record<string, unknown> = {
    runAs: raw.runAs ?? raw.run_as, uid: raw.uid, gid: raw.gid,
    linuxCapabilities: raw.linuxCapabilities ?? raw.linux_capabilities,
    noNewPrivileges: raw.noNewPrivileges ?? raw.no_new_privileges,
    readOnly: raw.readOnly ?? raw.read_only,
    writableMounts: raw.writableMounts ?? raw.writable_mounts, sourceWrite: raw.sourceWrite ?? raw.source_write,
    mcpTools: raw.mcpTools ?? raw.mcp_tools, services: raw.services, network: raw.network,
  };
  const runAs = input.runAs === undefined ? undefined : input.runAs === "sandbox" || input.runAs === "root" ? input.runAs : undefined;
  if (input.runAs !== undefined && !runAs) throw new Error("PERMISSION_REQUEST_INVALID:runAs");
  const network = input.network === undefined ? undefined : input.network === "none" || input.network === "egress" || input.network === "bridge" ? input.network : undefined;
  if (input.network !== undefined && !network) throw new Error("PERMISSION_REQUEST_INVALID:network");
  if (input.sourceWrite !== undefined && typeof input.sourceWrite !== "boolean") throw new Error("PERMISSION_REQUEST_INVALID:sourceWrite");
  const uid = input.uid === undefined ? undefined : typeof input.uid === "number" ? input.uid : Number.NaN;
  const gid = input.gid === undefined ? undefined : typeof input.gid === "number" ? input.gid : Number.NaN;
  if (uid !== undefined && (!Number.isSafeInteger(uid) || uid < 0 || uid > 65535)) throw new Error("PERMISSION_REQUEST_INVALID:uid");
  if (gid !== undefined && (!Number.isSafeInteger(gid) || gid < 0 || gid > 65535)) throw new Error("PERMISSION_REQUEST_INVALID:gid");
  if (input.noNewPrivileges !== undefined && typeof input.noNewPrivileges !== "boolean") throw new Error("PERMISSION_REQUEST_INVALID:noNewPrivileges");
  if (input.readOnly !== undefined && typeof input.readOnly !== "boolean") throw new Error("PERMISSION_REQUEST_INVALID:readOnly");
  const writableMounts = input.writableMounts === undefined ? undefined : (() => {
    if (!Array.isArray(input.writableMounts) || input.writableMounts.length > 32) throw new Error("PERMISSION_REQUEST_INVALID:writableMounts");
    return input.writableMounts.map((mount) => {
      if (!mount || typeof mount !== "object" || Array.isArray(mount)) throw new Error("PERMISSION_REQUEST_INVALID:writableMounts");
      const item = mount as Record<string, unknown>;
      const sourceRef = item.sourceRef ?? item.source_ref;
      if (Object.keys(item).some((key) => key !== "sourceRef" && key !== "source_ref" && key !== "target") || typeof sourceRef !== "string" || !grantKey.test(sourceRef) || typeof item.target !== "string" || !containerPath.test(item.target)) {
        throw new Error("PERMISSION_REQUEST_INVALID:writableMounts");
      }
      return { sourceRef, target: item.target };
    });
  })();
  const linuxCapabilities = stringList(input.linuxCapabilities, capabilityName, "linuxCapabilities");
  const mcpTools = stringList(input.mcpTools, grantKey, "mcpTools");
  const services = stringList(input.services, grantKey, "services");
  return {
    ...(runAs ? { runAs } : {}),
    ...(uid !== undefined ? { uid } : {}),
    ...(gid !== undefined ? { gid } : {}),
    ...(linuxCapabilities ? { linuxCapabilities } : {}),
    ...(input.noNewPrivileges !== undefined ? { noNewPrivileges: input.noNewPrivileges as boolean } : {}),
    ...(input.readOnly !== undefined ? { readOnly: input.readOnly as boolean } : {}),
    ...(writableMounts ? { writableMounts } : {}),
    ...(input.sourceWrite === true ? { sourceWrite: true } : {}),
    ...(mcpTools ? { mcpTools } : {}),
    ...(services ? { services } : {}),
    ...(network ? { network } : {}),
  };
}

export interface RuntimeRevision {
  id: string;
  businessSystemId: string;
  targetKind: RuntimeTargetKind;
  targetId: string;
  parentRevisionId?: string;
  capabilities: Record<string, unknown>;
  configuration: Record<string, unknown>;
  patchSummary: string;
  patchDigest?: string;
  createdBy: string;
  status: RuntimeRevisionStatus;
  createdAt: string;
  activatedAt?: string;
}

export interface RuntimeControlRequest {
  id: string;
  businessSystemId: string;
  targetKind: RuntimeTargetKind;
  targetId: string;
  revisionId?: string;
  kind: RuntimeControlKind;
  scope: RuntimeControlScope;
  reason: string;
  status: "requested" | "applied" | "failed" | "cancelled";
  createdBy: string;
  createdAt: string;
  appliedAt?: string;
}

export interface RuntimePermissionGrant {
  id: string;
  signalId: string;
  revisionId: string;
  controlId: string;
  businessSystemId: string;
  targetId: string;
  unitRunId: string;
  grant: OperatorSandboxGrant;
  grantDigest: string;
  reason: string;
  createdBy: string;
  createdAt: string;
}

export interface CapabilityResolutionRequired {
  needsHuman: true;
  state: "needs_human";
  cardId: string;
  actionRequestId?: string;
}

export interface ImprovementRequest {
  id: string;
  businessSystemId: string;
  projectId?: string;
  sourceRunId?: string;
  artifactRefs: string[];
  materialRefs: string[];
  feedback: string;
  decision?: "retry" | "new_run" | "patch_machine" | "patch_operator" | "combined";
  targetRunId?: string;
  status: "requested" | "planned" | "running" | "completed" | "failed";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function json(value: unknown): string { return JSON.stringify(value ?? {}); }
function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}
function parseList(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []; }
  catch { return []; }
}

function operatorProfileWithoutImage(store: SqliteStore, target: { harnessRuntime?: string }): { id: string; image?: string } | undefined {
  const profiles = store.listHarnessProfiles().filter((profile) => profile.role === "operator");
  const normalized = target.harnessRuntime?.trim().replace(/^OperatorRuntime:/i, "").replace(/@[0-9]+$/, "").toLowerCase();
  const selected = target.harnessRuntime
    ? profiles.find((profile) => profile.id === `operator:${normalized}` || profile.runtime.toLowerCase() === normalized)
    : profiles.length === 1 ? profiles[0] : undefined;
  return selected ? { id: selected.id, image: selected.image } : undefined;
}

/** Durable Foreman-controlled revisions while preserving one business Machine or Operator node. */
export class RuntimeRevisionStore {
  constructor(private readonly store: SqliteStore) { this.ensureSchema(); }

  private ensureSchema(): void {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS runtime_revisions (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL, parent_revision_id TEXT, capabilities TEXT NOT NULL DEFAULT '{}',
        configuration TEXT NOT NULL DEFAULT '{}', patch_summary TEXT NOT NULL, patch_digest TEXT,
        created_by TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, activated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS runtime_revisions_target ON runtime_revisions(business_system_id,target_kind,target_id,created_at,id);
      CREATE TABLE IF NOT EXISTS runtime_control_requests (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL, revision_id TEXT, kind TEXT NOT NULL, scope TEXT NOT NULL,
        reason TEXT NOT NULL, status TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, applied_at TEXT
      );
      CREATE INDEX IF NOT EXISTS runtime_controls_target ON runtime_control_requests(business_system_id,target_kind,target_id,created_at,id);
      CREATE TABLE IF NOT EXISTS runtime_permission_grants (
        id TEXT PRIMARY KEY, signal_id TEXT NOT NULL, revision_id TEXT NOT NULL, control_id TEXT NOT NULL UNIQUE,
        business_system_id TEXT NOT NULL, target_id TEXT NOT NULL, unit_run_id TEXT NOT NULL,
        grant TEXT NOT NULL, grant_digest TEXT NOT NULL, reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS runtime_permission_grants_signal ON runtime_permission_grants(signal_id);
      CREATE TABLE IF NOT EXISTS improvement_requests (
        id TEXT PRIMARY KEY, business_system_id TEXT NOT NULL, project_id TEXT, source_run_id TEXT,
        artifact_refs TEXT NOT NULL DEFAULT '[]', material_refs TEXT NOT NULL DEFAULT '[]', feedback TEXT NOT NULL,
        decision TEXT, target_run_id TEXT, status TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS improvements_system ON improvement_requests(business_system_id,created_at,id);
    `);
  }

  createRevision(input: {
    businessSystemId: string;
    targetKind: RuntimeTargetKind;
    targetId: string;
    parentRevisionId?: string;
    capabilities?: Record<string, unknown>;
    configuration?: Record<string, unknown>;
    patchSummary: string;
    patchDigest?: string;
    createdBy?: string;
    activate?: boolean;
  }): RuntimeRevision {
    if (input.targetKind === "operator") {
      const configuration = input.configuration ?? {};
      const candidate = configuration.sandboxGrant ?? input.capabilities?.sandboxGrant;
      if (candidate !== undefined) validateOperatorSandboxGrant(candidate);
    }
    const now = this.store.timestamp();
    const value: RuntimeRevision = {
      id: this.store.uuid(), businessSystemId: input.businessSystemId, targetKind: input.targetKind, targetId: input.targetId,
      parentRevisionId: input.parentRevisionId, capabilities: input.capabilities ?? {}, configuration: input.configuration ?? {},
      patchSummary: input.patchSummary, patchDigest: input.patchDigest, createdBy: input.createdBy ?? "foreman",
      status: input.activate === false ? "draft" : "active", createdAt: now, activatedAt: input.activate === false ? undefined : now,
    };
    this.store.db.transaction(() => {
      if (value.status === "active") this.store.db.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active'").run(value.businessSystemId, value.targetKind, value.targetId);
      this.store.db.query(`INSERT INTO runtime_revisions
        (id,business_system_id,target_kind,target_id,parent_revision_id,capabilities,configuration,patch_summary,patch_digest,created_by,status,created_at,activated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(value.id, value.businessSystemId, value.targetKind, value.targetId, value.parentRevisionId ?? null,
        json(value.capabilities), json(value.configuration), value.patchSummary, value.patchDigest ?? null, value.createdBy, value.status, value.createdAt, value.activatedAt ?? null);
    }).immediate();
    return value;
  }

  getActive(businessSystemId: string, targetKind: RuntimeTargetKind, targetId: string): RuntimeRevision | undefined {
    const row = this.store.db.query("SELECT * FROM runtime_revisions WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1").get(businessSystemId, targetKind, targetId) as any;
    return row ? this.fromRevision(row) : undefined;
  }

  activateRevision(id: string): RuntimeRevision | undefined {
    const current = this.store.db.query("SELECT * FROM runtime_revisions WHERE id=?").get(id) as any;
    if (!current) return undefined;
    const activatedAt = this.store.timestamp();
    this.store.db.transaction(() => {
      this.store.db.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind=? AND target_id=? AND status='active' AND id<>?")
        .run(current.business_system_id, current.target_kind, current.target_id, id);
      this.store.db.query("UPDATE runtime_revisions SET status='active', activated_at=? WHERE id=?").run(activatedAt, id);
    }).immediate();
    return this.fromRevision(this.store.db.query("SELECT * FROM runtime_revisions WHERE id=?").get(id) as any);
  }

  /**
   * Rolls an active revision back to its recorded parent. The target keeps its
   * business identity while the revision history records the rollback.
   */
  rollbackRevision(id: string): RuntimeRevision | undefined {
    const current = this.store.db.query("SELECT * FROM runtime_revisions WHERE id=?").get(id) as any;
    if (!current) return undefined;
    const parentId = typeof current.parent_revision_id === "string" ? current.parent_revision_id : undefined;
    const parent = parentId
      ? this.store.db.query("SELECT * FROM runtime_revisions WHERE id=? AND business_system_id=? AND target_kind=? AND target_id=?").get(parentId, current.business_system_id, current.target_kind, current.target_id) as any
      : undefined;
    const rolledAt = this.store.timestamp();
    this.store.db.transaction(() => {
      this.store.db.query("UPDATE runtime_revisions SET status='rolled_back', activated_at=? WHERE id=? AND status='active'").run(rolledAt, id);
      if (parent) {
        this.store.db.query("UPDATE runtime_revisions SET status='active', activated_at=? WHERE id=?").run(rolledAt, parent.id);
      }
    }).immediate();
    return parent ? this.fromRevision(this.store.db.query("SELECT * FROM runtime_revisions WHERE id=?").get(parent.id) as any) : undefined;
  }

  list(businessSystemId: string, targetKind?: RuntimeTargetKind, targetId?: string): RuntimeRevision[] {
    const clauses = ["business_system_id=?"];
    const params: unknown[] = [businessSystemId];
    if (targetKind) { clauses.push("target_kind=?"); params.push(targetKind); }
    if (targetId) { clauses.push("target_id=?"); params.push(targetId); }
    return this.store.db.query(`SELECT * FROM runtime_revisions WHERE ${clauses.join(" AND ")} ORDER BY created_at,id`).all(...params).map((row: any) => this.fromRevision(row));
  }

  requestControl(input: Omit<RuntimeControlRequest, "id" | "status" | "createdAt"> & { createdBy?: string }): RuntimeControlRequest {
    const value: RuntimeControlRequest = { ...input, id: this.store.uuid(), status: "requested", createdBy: input.createdBy ?? "foreman", createdAt: this.store.timestamp() };
    this.store.db.query(`INSERT INTO runtime_control_requests
      (id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at,applied_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)`).run(value.id, value.businessSystemId, value.targetKind, value.targetId, value.revisionId ?? null,
      value.kind, value.scope, value.reason, value.status, value.createdBy, value.createdAt);
    return value;
  }

  grantOperatorPermission(input: Record<string, unknown>): RuntimeControlRequest & {
    revision: RuntimeRevision;
    permissionGrant: RuntimePermissionGrant;
    dispatchRunIds: string[];
    interrupted: Array<{ runId: string; unitRunId: string; sessionId: string }>;
  } {
    const businessSystemId = String(input.businessSystemId ?? input.business_system_id ?? "");
    const targetId = String(input.targetId ?? input.target_id ?? "");
    const target = this.store.getBusinessUnit(targetId);
    const grant = validateOperatorSandboxGrant(input.grant ?? input.permissionRequest ?? input.permission_request);
    if (target && target.businessSystemId === businessSystemId && target.kind === "operator" && Object.keys(grant).length > 0) {
      const profile = operatorProfileWithoutImage(this.store, target);
      if (profile && !profile.image) {
        const signalId = typeof (input.signalId ?? input.signal_id) === "string" ? String(input.signalId ?? input.signal_id) : undefined;
        const signal = signalId
          ? this.store.listOperatorSignals(businessSystemId, 500).find((item) => item.id === signalId)
          : this.store.listOperatorSignals(businessSystemId, 500).reverse().find((item) => item.kind === "permission_request" && item.unitId === targetId);
        const unitRunId = typeof (input.unitRunId ?? input.unit_run_id) === "string" ? String(input.unitRunId ?? input.unit_run_id) : signal?.unitRunId;
        if (unitRunId) {
          const card = this.store.prepareCapabilityResolution({ businessSystemId, targetId, unitRunId, signalId: signal?.id, profileId: profile.id, projectId: target.projectId, grant });
          if (card) return { needsHuman: true, state: "needs_human", cardId: card.id, actionRequestId: typeof card.payload.source_action_id === "string" ? card.payload.source_action_id : undefined } as any;
        }
      }
    }
    return this.store.db.transaction(() => {
      const businessSystemId = String(input.businessSystemId ?? input.business_system_id ?? "");
      const targetId = String(input.targetId ?? input.target_id ?? "");
      let signalId = typeof (input.signalId ?? input.signal_id) === "string" ? String(input.signalId ?? input.signal_id) : "";
      if (!businessSystemId || !targetId) throw new Error("PERMISSION_GRANT_SIGNAL_REQUIRED");
      const target = this.store.getBusinessUnit(targetId);
      if (!target || target.businessSystemId !== businessSystemId || target.kind !== "operator") throw new Error("PERMISSION_GRANT_TARGET_INVALID");
      if (!signalId) {
        signalId = this.store.db.query<{ id: string }>(
          "SELECT id FROM operator_foreman_signals WHERE business_system_id=? AND unit_id=? AND kind='permission_request' AND status IN ('queued','acknowledged') ORDER BY created_at DESC,id DESC LIMIT 1",
        ).get(businessSystemId, targetId)?.id ?? "";
      }
      if (!signalId) throw new Error("PERMISSION_GRANT_SIGNAL_REQUIRED");
      const signal = this.store.db.query<{ id: string; unit_run_id: string; unit_id: string; kind: string; requires_action: number; status: string; source: string; required_resource: string | null; foreman_inbox_id: string | null }>(
        "SELECT id,unit_run_id,unit_id,kind,requires_action,status,source,required_resource,foreman_inbox_id FROM operator_foreman_signals WHERE id=? AND business_system_id=?",
      ).get(signalId, businessSystemId);
      const existing = this.store.db.query<any>("SELECT * FROM runtime_permission_grants WHERE signal_id=? ORDER BY created_at DESC,id DESC LIMIT 1").get(signalId);
      const paused = signal && this.store.db.query<{ status: string; error: string | null; waiting_foreman_id: string | null }>("SELECT status,error,waiting_foreman_id FROM unit_runs WHERE id=?").get(signal.unit_run_id);
      if (!signal || signal.kind !== "permission_request" || !signal.requires_action || signal.status === "cancelled" || signal.status === "denied" || (signal.status === "resolved" && !existing && !(paused?.status === "waiting_resources" && paused.error === "waiting-foreman-action")) || signal.unit_id !== targetId) {
        throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      }
      const unitRunId = typeof (input.unitRunId ?? input.unit_run_id) === "string" ? String(input.unitRunId ?? input.unit_run_id) : signal.unit_run_id;
      if (unitRunId !== signal.unit_run_id) throw new Error("PERMISSION_GRANT_UNIT_RUN_INVALID");
      if (existing) {
        const revisionRow = this.store.db.query<any>("SELECT * FROM runtime_revisions WHERE id=?").get(existing.revision_id);
        const controlRow = this.store.db.query<any>("SELECT * FROM runtime_control_requests WHERE id=?").get(existing.control_id);
        if (!revisionRow || !controlRow) throw new Error("PERMISSION_GRANT_RECORD_INVALID");
        return {
          ...this.fromControl(controlRow),
          revision: this.fromRevision(revisionRow),
          permissionGrant: {
            id: existing.id, signalId: existing.signal_id, revisionId: existing.revision_id, controlId: existing.control_id,
            businessSystemId: existing.business_system_id, targetId: existing.target_id, unitRunId: existing.unit_run_id,
            grant: validateOperatorSandboxGrant(parseJson(existing.grant)), grantDigest: existing.grant_digest,
            reason: existing.reason, createdBy: existing.created_by, createdAt: existing.created_at,
          },
          dispatchRunIds: [], interrupted: [],
        };
      }
      const grant = validateOperatorSandboxGrant(input.grant ?? input.permissionRequest ?? input.permission_request);
      const startupNetwork = signal.source === "platform" && signal.required_resource === "sandbox-network";
      if (paused?.status === "waiting_resources" && paused.waiting_foreman_id && paused.waiting_foreman_id !== signal.foreman_inbox_id) {
        throw new Error("PERMISSION_GRANT_SIGNAL_INVALID");
      }
      if (startupNetwork && (
        paused?.status !== "waiting_resources" || paused.error !== "waiting-foreman-action" || paused.waiting_foreman_id !== signal.foreman_inbox_id
        || !signal.foreman_inbox_id || grant.network !== "bridge" || Object.keys(grant).length !== 1 || (input.scope !== undefined && input.scope !== "queued")
      )) throw new Error("PERMISSION_GRANT_STARTUP_SCOPE_INVALID");
      const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason.trim() : "Foreman approved Operator permission request";
      const createdBy = typeof input.createdBy === "string" && input.createdBy.trim() ? input.createdBy.trim() : "foreman";
      const scope: RuntimeControlScope = input.scope === "future" || input.scope === "running" ? input.scope : "queued";
      const now = this.store.timestamp();
      const parentRevision = this.store.db.query<{ id: string; capabilities: string; configuration: string }>(
        "SELECT id,capabilities,configuration FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1",
      ).get(businessSystemId, targetId);
      const previousConfiguration = startupNetwork ? parseJson(parentRevision?.configuration) : {};
      const previousGrant = previousConfiguration.sandboxGrant ?? previousConfiguration.sandbox_grant;
      const sandboxGrant = previousGrant === undefined ? grant : { ...validateOperatorSandboxGrant(previousGrant), ...grant };
      const revision: RuntimeRevision = {
        id: this.store.uuid(), businessSystemId, targetKind: "operator", targetId, parentRevisionId: parentRevision?.id,
        capabilities: { ...(startupNetwork ? parseJson(parentRevision?.capabilities) : {}), ...grant },
        configuration: { ...previousConfiguration, sandboxGrant },
        patchSummary: typeof input.patchSummary === "string" && input.patchSummary.trim() ? input.patchSummary.trim() : reason,
        patchDigest: typeof input.patchDigest === "string" ? input.patchDigest : undefined,
        createdBy, status: "draft", createdAt: now,
      };
      this.store.db.query(`INSERT INTO runtime_revisions
        (id,business_system_id,target_kind,target_id,parent_revision_id,capabilities,configuration,patch_summary,patch_digest,created_by,status,created_at,activated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).run(revision.id, businessSystemId, "operator", targetId, parentRevision?.id ?? null,
        json(revision.capabilities), json(revision.configuration), revision.patchSummary, revision.patchDigest ?? null, createdBy, "draft", now);
      const control: RuntimeControlRequest = {
        id: this.store.uuid(), businessSystemId, targetKind: "operator", targetId, revisionId: revision.id,
        kind: "patch", scope, reason, status: "requested", createdBy, createdAt: now,
      };
      this.store.db.query(`INSERT INTO runtime_control_requests
        (id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at,applied_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)`).run(control.id, businessSystemId, "operator", targetId, revision.id, "patch", scope, reason, "requested", createdBy, now);
      const grantDigest = "sha256:" + createHash("sha256").update(JSON.stringify(grant)).digest("hex");
      const permissionGrant: RuntimePermissionGrant = {
        id: this.store.uuid(), signalId, revisionId: revision.id, controlId: control.id, businessSystemId, targetId, unitRunId,
        grant, grantDigest, reason, createdBy, createdAt: now,
      };
      this.store.db.query("INSERT INTO runtime_permission_grants(id,signal_id,revision_id,control_id,business_system_id,target_id,unit_run_id,grant,grant_digest,reason,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(permissionGrant.id, signalId, revision.id, control.id, businessSystemId, targetId, unitRunId, json(grant), grantDigest, reason, createdBy, now);
      this.store.db.query("UPDATE runtime_revisions SET status='superseded' WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active'").run(businessSystemId, targetId);
      this.store.db.query("UPDATE runtime_revisions SET status='active',activated_at=? WHERE id=?").run(now, revision.id);
      const effects: { dispatchRunIds: string[]; interrupted: Array<{ runId: string; unitRunId: string; sessionId: string }> } = { dispatchRunIds: [], interrupted: [] };
      if (scope !== "future") {
        const rows = this.store.db.query<{ run_id: string; unit_run_id: string; status: string; session_id: string | null }>(
          "SELECT unit.run_id,unit.id AS unit_run_id,unit.status,unit.session_id FROM unit_runs AS unit JOIN business_runs AS run ON run.id=unit.run_id WHERE run.business_system_id=? AND unit.unit_id=? AND run.status IN ('queued','running','failed') AND (? IS NULL OR unit.id=?)",
        ).all(businessSystemId, targetId, startupNetwork ? unitRunId : null, startupNetwork ? unitRunId : null);
        for (const row of rows) {
          const waiting = row.unit_run_id === unitRunId && row.status === "waiting_resources";
          const running = row.status === "running" && scope === "running";
          const queued = row.status === "queued" && scope === "queued";
          if (!waiting && !running && !queued) continue;
          if (running && row.session_id) effects.interrupted.push({ runId: row.run_id, unitRunId: row.unit_run_id, sessionId: row.session_id });
          if (waiting || running) {
            this.store.db.query("UPDATE unit_runs SET status='queued',session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=? WHERE id=?").run(now, row.unit_run_id);
            this.store.db.query("DELETE FROM unit_run_owners WHERE unit_run_id=?").run(row.unit_run_id);
            if (running) this.store.appendUnitActivityChanged(businessSystemId, this.store.getBusinessUnit(targetId)?.projectId);
          }
          this.store.db.query("UPDATE business_runs SET status='queued',updated_at=? WHERE id=? AND status<>'completed'").run(now, row.run_id);
          this.store.authorizeBusinessRunDispatch(row.run_id);
          effects.dispatchRunIds.push(row.run_id);
        }
        this.store.db.query("UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=? AND status IN ('queued','acknowledged')").run(now, signalId);
      }
      if (startupNetwork) this.store.recordActionReceipt(`action:${signalId}`, "applied", { permissionGrantId: permissionGrant.id, unitRunId, dispatchRunIds: effects.dispatchRunIds });
      this.store.db.query("UPDATE runtime_control_requests SET status='applied',applied_at=? WHERE id=?").run(now, control.id);
      const appliedControl = { ...control, status: "applied" as const, appliedAt: now };
      this.store.appendEvent("operator.permission.granted", { id: permissionGrant.id, signalId, revisionId: revision.id, controlId: control.id, businessSystemId, targetId, unitRunId, grantDigest, reason, createdBy, createdAt: now });
      this.store.appendEvent("runtime.control.applied", { ...appliedControl, grantDigest, dispatchRunIds: [...new Set(effects.dispatchRunIds)] });
      return { ...appliedControl, revision: { ...revision, status: "active" as const, activatedAt: now }, permissionGrant, dispatchRunIds: [...new Set(effects.dispatchRunIds)], interrupted: effects.interrupted };
    }).immediate();
  }

  markControl(id: string, status: RuntimeControlRequest["status"]): RuntimeControlRequest | undefined {
    const appliedAt = status === "applied" ? this.store.timestamp() : undefined;
    this.store.db.query("UPDATE runtime_control_requests SET status=?,applied_at=? WHERE id=?").run(status, appliedAt ?? null, id);
    const row = this.store.db.query("SELECT * FROM runtime_control_requests WHERE id=?").get(id) as any;
    return row ? this.fromControl(row) : undefined;
  }

  controls(businessSystemId: string, targetKind?: RuntimeTargetKind, targetId?: string): RuntimeControlRequest[] {
    const clauses = ["business_system_id=?"];
    const params: unknown[] = [businessSystemId];
    if (targetKind) { clauses.push("target_kind=?"); params.push(targetKind); }
    if (targetId) { clauses.push("target_id=?"); params.push(targetId); }
    return this.store.db.query(`SELECT * FROM runtime_control_requests WHERE ${clauses.join(" AND ")} ORDER BY created_at,id`).all(...params).map((row: any) => this.fromControl(row));
  }

  createImprovement(input: Omit<ImprovementRequest, "id" | "status" | "createdAt" | "updatedAt"> & { createdBy?: string }): ImprovementRequest {
    const now = this.store.timestamp();
    const value: ImprovementRequest = { ...input, id: this.store.uuid(), status: "requested", createdBy: input.createdBy ?? "user", createdAt: now, updatedAt: now };
    this.store.db.query(`INSERT INTO improvement_requests
      (id,business_system_id,project_id,source_run_id,artifact_refs,material_refs,feedback,decision,target_run_id,status,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(value.id, value.businessSystemId, value.projectId ?? null, value.sourceRunId ?? null,
      json(value.artifactRefs), json(value.materialRefs), value.feedback, value.decision ?? null, value.targetRunId ?? null, value.status, value.createdBy, value.createdAt, value.updatedAt);
    return value;
  }

  listImprovements(businessSystemId: string): ImprovementRequest[] {
    return this.store.db.query("SELECT * FROM improvement_requests WHERE business_system_id=? ORDER BY created_at,id").all(businessSystemId).map((row: any) => ({
      id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined, sourceRunId: row.source_run_id ?? undefined,
      artifactRefs: parseList(row.artifact_refs), materialRefs: parseList(row.material_refs), feedback: row.feedback, decision: row.decision ?? undefined,
      targetRunId: row.target_run_id ?? undefined, status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
    }));
  }

  getImprovement(id: string): ImprovementRequest | undefined {
    const row = this.store.db.query("SELECT * FROM improvement_requests WHERE id=?").get(id) as any;
    return row ? this.fromImprovement(row) : undefined;
  }

  updateImprovement(id: string, patch: Partial<Pick<ImprovementRequest, "decision" | "targetRunId" | "status">>): ImprovementRequest | undefined {
    const current = this.getImprovement(id);
    if (!current) return undefined;
    const updatedAt = this.store.timestamp();
    this.store.db.query(`UPDATE improvement_requests
      SET decision=COALESCE(?,decision), target_run_id=COALESCE(?,target_run_id), status=COALESCE(?,status), updated_at=?
      WHERE id=?`).run(patch.decision ?? null, patch.targetRunId ?? null, patch.status ?? null, updatedAt, id);
    return this.getImprovement(id);
  }

  private fromRevision(row: any): RuntimeRevision {
    return { id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id,
      parentRevisionId: row.parent_revision_id ?? undefined, capabilities: parseJson(row.capabilities), configuration: parseJson(row.configuration),
      patchSummary: row.patch_summary, patchDigest: row.patch_digest ?? undefined, createdBy: row.created_by, status: row.status, createdAt: row.created_at, activatedAt: row.activated_at ?? undefined };
  }
  private fromControl(row: any): RuntimeControlRequest {
    return { id: row.id, businessSystemId: row.business_system_id, targetKind: row.target_kind, targetId: row.target_id, revisionId: row.revision_id ?? undefined,
      kind: row.kind, scope: row.scope, reason: row.reason, status: row.status, createdBy: row.created_by, createdAt: row.created_at, appliedAt: row.applied_at ?? undefined };
  }
  private fromImprovement(row: any): ImprovementRequest {
    return {
      id: row.id, businessSystemId: row.business_system_id, projectId: row.project_id ?? undefined,
      sourceRunId: row.source_run_id ?? undefined, artifactRefs: parseList(row.artifact_refs), materialRefs: parseList(row.material_refs),
      feedback: row.feedback, decision: row.decision ?? undefined, targetRunId: row.target_run_id ?? undefined,
      status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}
