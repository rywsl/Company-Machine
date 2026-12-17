import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { SecretRequest } from "./models";
import { operatorResourceWait, ordinaryBrowserWait, requestedBinding, type ResourceWait } from "./operator-resource-proof";
import { upsert } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { isDeploymentVaultReference, openBaoVaultKey } from "./vault";

export const businessResourceSource = "resource_dispatch";
export const businessResourceGrantSchema = `
  CREATE TABLE IF NOT EXISTS business_resource_grants (
    unit_id VARCHAR(191) NOT NULL, binding_name VARCHAR(191) NOT NULL,
    kind VARCHAR(32) NOT NULL, resource_id VARCHAR(191) NOT NULL,
    revoked_at VARCHAR(40), updated_at VARCHAR(40) NOT NULL,
    PRIMARY KEY (unit_id,binding_name)
  );
  CREATE TABLE IF NOT EXISTS business_resource_uses (
    unit_run_id VARCHAR(191) NOT NULL, resource_id VARCHAR(191) NOT NULL,
    claim_key VARCHAR(191) NOT NULL,
    PRIMARY KEY (unit_run_id,resource_id)
  );
  CREATE TABLE IF NOT EXISTS business_resource_resolutions (
    signal_id VARCHAR(191) NOT NULL, name VARCHAR(191) NOT NULL,
    kind VARCHAR(32) NOT NULL, resource_id VARCHAR(191) NOT NULL,
    PRIMARY KEY (signal_id,name)
  );
`;

export type BusinessResourceKind = "secret" | "machine" | "browser_account";
export type BusinessResourceDescriptor = {
  id: string;
  kind: BusinessResourceKind;
  provider: string;
  authKind: string;
  capabilities: string[];
  binding?: { projectId?: string; systemId?: string; unitId?: string };
};
type Database = StateDatabase | AsyncStateDatabase;
type Store = SqliteStore | AsyncBusinessStore;
type Grant = { name: string; kind: BusinessResourceKind; resourceId: string };
type WaitRow = { id: string; run_id: string; unit_run_id: string; unit_id: string; business_system_id: string; project_id: string; foreman_inbox_id: string; refs: string; detail: string | null; foreman_status: string; required_resource: string | null; requested_action: string | null; ordinary?: boolean };

const waitSelect = `SELECT signal.id,signal.run_id,signal.unit_run_id,signal.unit_id,signal.business_system_id,
  signal.project_id,signal.foreman_inbox_id,signal.refs,signal.detail,signal.required_resource,signal.requested_action,inbox.status AS foreman_status
  FROM operator_foreman_signals AS signal JOIN unit_runs AS unit ON unit.id=signal.unit_run_id AND unit.run_id=signal.run_id
  JOIN business_runs AS run ON run.id=signal.run_id
  JOIN foreman_outbox AS inbox ON inbox.id=signal.foreman_inbox_id
  WHERE signal.source='resource_dispatch' AND signal.status IN ('queued','acknowledged')
    AND unit.waiting_foreman_id=signal.foreman_inbox_id AND unit.status='waiting_resources'
    AND unit.unit_id=signal.unit_id AND (signal.attempt IS NULL OR unit.attempt=signal.attempt)
    AND run.business_system_id=signal.business_system_id
    AND run.status IN ('queued','running','failed','paused')`;

const safeText = (value: unknown, fallback: string) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/.test(value) ? value : fallback;
const safeCapabilities = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/.test(item)))].sort()
  : [];

export function describeBusinessResource(input: {
  id: string;
  kind: BusinessResourceKind;
  metadata?: Record<string, unknown>;
  binding?: BusinessResourceDescriptor["binding"];
  provider?: string;
  authKind?: string;
  capabilities?: unknown;
}): BusinessResourceDescriptor {
  const metadata = input.metadata ?? {};
  const resource = metadata.resource && typeof metadata.resource === "object" && !Array.isArray(metadata.resource)
    ? metadata.resource as Record<string, unknown> : {};
  return {
    id: input.id,
    kind: input.kind,
    provider: safeText(input.provider ?? resource.provider ?? metadata.provider, input.kind === "browser_account" ? "browser" : input.kind),
    authKind: safeText(input.authKind ?? resource.authKind ?? resource.auth_kind ?? metadata.authKind ?? metadata.auth_kind,
      input.kind === "browser_account" ? "browser" : input.kind),
    capabilities: safeCapabilities(input.capabilities ?? resource.capabilities ?? metadata.capabilities),
    ...(input.binding && { binding: input.binding }),
  };
}

export async function getPendingBusinessResourceSignal(db: Database, signalId: string) {
  const row = await db.query<WaitRow>(waitSelect + " AND signal.id=?").get(signalId);
  if (row) return { ...row, names: JSON.parse(row.refs) as string[], operatorLogin: row.requested_action === "browser.authorization.request" };
  const wait = await db.query<WaitRow & ResourceWait>(ordinaryBrowserWait + " AND signal.id=?").get(signalId);
  if (!wait?.required_resource || !requestedBinding(wait, { name: wait.required_resource, kind: "browser_account", resourceId: "" })) return;
  return { ...wait, names: [wait.required_resource], ordinary: true, operatorLogin: false };
}

export async function hasBusinessResourceGrant(db: Database, unitId: string, kind: BusinessResourceKind, resourceId: string): Promise<boolean> {
  return Boolean(await db.query("SELECT 1 FROM business_resource_grants WHERE unit_id=? AND kind=? AND resource_id=? AND revoked_at IS NULL")
    .get(unitId, kind, resourceId));
}

export async function listBusinessResourceGrants(db: Database, unitId: string): Promise<Grant[]> {
  return await db.query<Grant>("SELECT binding_name AS name,kind,resource_id AS \"resourceId\" FROM business_resource_grants WHERE unit_id=? AND revoked_at IS NULL ORDER BY binding_name").all(unitId);
}

export async function readBoundBusinessSecrets(store: Store, unitRunId: string, claimKey: string, grants: Grant[]) {
  return Promise.all(grants.filter(({ kind }) => kind === "secret").map(async (grant) => ({
    ...grant, secret: await readBusinessSecret(store, unitRunId, claimKey, grant.resourceId),
  })));
}

async function readBusinessSecret(store: Store, unitRunId: string, claimKey: string, resourceId: string) {
  const columns = ["unit_run_id", "resource_id", "claim_key"];
  await store.db.query(upsert(store.db.dialect ?? "sqlite", "business_resource_uses", columns, columns.slice(0, 2), [columns[2]]))
    .run(unitRunId, resourceId, claimKey);
  return store.getSecretRequest(resourceId);
}

export function isBusinessCredentialName(name: unknown): name is string {
  return typeof name === "string" && /^[A-Z][A-Z0-9_]{0,95}$/.test(name)
    && !/^(?:PATH|HOME|USERPROFILE|SYSTEMROOT|COMSPEC|SHELL|TMP|TEMP|TMPDIR|LD_.*|DYLD_.*|NODE_.*|BUN_.*|MAO_.*|GIT_.*|DOCKER_.*|PODMAN_.*|KIRI_.*|CONTAINER_HOST|CONTAINER_CONNECTION|CONTAINERS_.*|REGISTRY_AUTH_FILE)$/.test(name);
}

export function businessResourceSignal(unit: { id: string; businessSystemId: string; projectId?: string }, attempt: { id: string; runId: string }, needs: ReadonlyMap<string, string | undefined>) {
  const names = [...needs.keys()].sort();
  return {
    runId: attempt.runId, unitRunId: attempt.id, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId: unit.projectId,
    kind: "secret_request", severity: "blocking", source: businessResourceSource, requiredResource: names[0],
    summary: `Operator 向 Foreman 申请 ${names.join("、")}`,
    detail: [...needs].flatMap(([name, purpose]) => purpose ? [`${name} ${purpose}`] : []).join("\n").slice(0, 2000),
    refs: names, requiresAction: true, requestedAction: "在工厂资源中查找并绑定，或发起授权",
  } as const;
}

const key = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,190}$/.test(value);

async function applyGrant(store: Store, unitId: string, grant: Grant, signalId?: string) {
  const previous = await store.db.query<Grant>('SELECT binding_name AS name,kind,resource_id AS "resourceId" FROM business_resource_grants WHERE unit_id=? AND binding_name=? AND revoked_at IS NULL')
    .get(unitId, grant.name);
  const columns = ["unit_id", "binding_name", "kind", "resource_id", "revoked_at", "updated_at"];
  await store.db.query(upsert(store.db.dialect ?? "sqlite", "business_resource_grants", columns, columns.slice(0, 2), columns.slice(2)))
    .run(unitId, grant.name, grant.kind, grant.resourceId, null, store.timestamp());
  if (signalId) {
    const resolutionColumns = ["signal_id", "name", "kind", "resource_id"];
    await store.db.query(upsert(store.db.dialect ?? "sqlite", "business_resource_resolutions", resolutionColumns, resolutionColumns.slice(0, 2), resolutionColumns.slice(2)))
      .run(signalId, grant.name, grant.kind, grant.resourceId);
  }
  if (previous?.kind === "secret" && (grant.kind !== previous.kind || grant.resourceId !== previous.resourceId)) {
    await fenceGrantedCredential(store, unitId, previous.resourceId);
  }
  await store.appendEvent("business.resource.bound", { unitId, ...grant });
}

async function fenceGrantedCredential(store: Store, unitId: string, resourceId: string) {
  const claim = "getUnitRunOwnerToken" in store
    ? "(SELECT owner.token FROM unit_run_owners AS owner WHERE owner.unit_run_id=unit_runs.id)"
    : "unit_runs.session_id";
  await store.db.query(`UPDATE unit_runs SET error='project-secret-updated',updated_at=?
    WHERE unit_id=? AND status='running' AND EXISTS (
      SELECT 1 FROM business_resource_uses AS used WHERE used.unit_run_id=unit_runs.id AND used.resource_id=? AND used.claim_key=${claim}
    )`).run(store.timestamp(), unitId, resourceId);
}

/** Recovered by the control plane even when there is no open browser or Foreman session. */
export async function recoverBusinessResourceWaits(store: Store): Promise<string[]> {
  const runs = new Set<string>();
  const ordinary = await store.db.query<WaitRow & {required_resource: string}>(ordinaryBrowserWait + ` AND EXISTS (
    SELECT 1 FROM browser_authorizations ticket WHERE ticket.id=signal.id AND ticket.status IN ('finishing','applied'))`).all();
  const waits = await store.db.query<WaitRow>(waitSelect).all();
  for (const row of [...waits, ...ordinary.map(item => ({ ...item, ordinary: true }))]) {
    const names = row.ordinary && row.required_resource ? [row.required_resource] : JSON.parse(row.refs) as string[];
    if (!names.length) continue;
    const grants = await store.db.query<Grant>('SELECT name,kind,resource_id AS "resourceId" FROM business_resource_resolutions WHERE signal_id=? ORDER BY name').all(row.id);
    const bindings = names.flatMap((name) => grants.filter((grant) => grant.name === name));
    if (bindings.length !== names.length || (row.ordinary && bindings[0]?.kind !== "browser_account")) continue;
    if (!await store.completeBusinessResourceWait(row, bindings)) continue;
    runs.add(row.run_id);
  }
  return [...runs];
}

// Serialize the final authorization check with cancellation and retries. A stale browser
// callback must not leave behind a live grant, even when the subsequent resume is fenced.
async function bindOperatorLogin(store: Store, signal: WaitRow, name: string, accountId: string) {
  const dialect = store.db.dialect ?? "sqlite";
  const active = (signal.ordinary ? ordinaryBrowserWait : waitSelect) + ` AND signal.id=? AND EXISTS (
    SELECT 1 FROM browser_authorizations ticket JOIN human_action_cards card ON card.source_ref=ticket.id
    WHERE ticket.id=signal.id AND ticket.status='finishing' AND card.kind='browser_authorization' AND card.idempotency_key=?
      AND card.project_id=signal.project_id AND card.status IN ('open','claimed'))
    AND NOT EXISTS (SELECT 1 FROM business_resource_resolutions r WHERE r.signal_id=signal.id AND r.name=?)
    AND NOT EXISTS (SELECT 1 FROM business_resource_grants g WHERE g.unit_id=signal.unit_id
      AND g.binding_name=? AND g.revoked_at IS NULL AND g.kind<>'browser_account')`;
  const grants = ["unit_id","binding_name","kind","resource_id","revoked_at","updated_at"];
  const resolutions = ["signal_id","name","kind","resource_id"];
  const writes = [
    [upsert(dialect,"business_resource_grants",grants,grants.slice(0,2),grants.slice(2)),
      signal.unit_id,name,"browser_account",accountId,null,store.timestamp()],
    [upsert(dialect,"business_resource_resolutions",resolutions,resolutions.slice(0,2),resolutions.slice(2)),
      signal.id,name,"browser_account",accountId],
  ] as const;
  const bound = "getUnitRunOwnerToken" in store ? store.db.transaction(() => {
    if (!store.db.query(active).get(signal.id,"browser-auth:"+signal.id,name,name)) return false;
    for (const [sql,...values] of writes) store.db.query(sql).run(...values);
    return true;
  }).immediate() : await store.db.transaction(async db => {
    if (dialect !== "sqlite") await db.query("SELECT id FROM business_runs WHERE id=? FOR UPDATE").get(signal.run_id);
    if (!await db.query(active).get(signal.id,"browser-auth:"+signal.id,name,name)) return false;
    for (const [sql,...values] of writes) await db.query(sql).run(...values);
    return true;
  });
  if (bound) await store.appendEvent("business.resource.bound", { unitId:signal.unit_id,name,kind:"browser_account",resourceId:accountId });
  return bound;
}

export async function completeBrowserResource(store: Store, input: { signalId: string; name: string; accountId: string; secretRequestId?: string }): Promise<string[]> {
  const signal = await getPendingBusinessResourceSignal(store.db, input.signalId);
  if (!signal?.names.includes(input.name)) return [];
  if (signal.operatorLogin || signal.ordinary) {
    const ticket = await store.db.query<{config:string}>("SELECT config FROM browser_authorizations WHERE id=? AND status IN ('finishing','applied')").get(signal.id);
    if (!ticket || input.secretRequestId || input.name !== signal.required_resource) return [];
    const config = JSON.parse(ticket.config);
    if (config.mode !== "web" || config.signalId !== signal.id || config.accountId !== input.accountId ||
        config.projectId !== signal.project_id || config.name !== input.name) return [];
    await bindOperatorLogin(store,signal,input.name,input.accountId);
    return recoverBusinessResourceWaits(store);
  }
  if (input.secretRequestId) {
    const item = await store.getSecretRequest(input.secretRequestId);
    if (item?.status !== "available" || item.projectId !== signal.project_id) return [];
    await applyGrant(store, signal.unit_id, { name: input.name, kind: "secret", resourceId: item.id }, signal.id);
  } else {
    await applyGrant(store, signal.unit_id, { name: input.name, kind: "browser_account", resourceId: input.accountId }, signal.id);
  }
  return recoverBusinessResourceWaits(store);
}

export const resourceWaitReady = (count: number) => `SELECT COUNT(*) AS count FROM business_resource_grants AS grant_row
  JOIN business_resource_resolutions AS resolution ON resolution.signal_id=? AND resolution.name=grant_row.binding_name
    AND resolution.kind=grant_row.kind AND resolution.resource_id=grant_row.resource_id
  LEFT JOIN secret_requests AS credential ON credential.id=grant_row.resource_id AND grant_row.kind='secret'
  LEFT JOIN business_units AS machine ON machine.id=grant_row.resource_id AND grant_row.kind='machine'
  WHERE grant_row.unit_id=? AND grant_row.revoked_at IS NULL
    AND grant_row.binding_name IN (${Array.from({ length: count }, () => "?").join(",")})
    AND (grant_row.kind='browser_account' OR credential.status='available' OR machine.status='ready')`;

export type BusinessResourceWait = WaitRow;
export type BusinessResourceBinding = Grant;

type BrowserAccount = { id: string; name: string; status?: string; provider?: string; authKind?: string; capabilities?: string[] };
type BusinessResourceRoutesOptions = {
  grantsChanged?:()=>void;
  store: Store;
  browserAccounts?: () => BrowserAccount[] | Promise<BrowserAccount[]>;
  readSecret: (ref: string) => Promise<string | undefined>;
  secretProvider?: "local" | "openbao";
  inboxId?: string;
  projectScope?: string;
  dispatch: (runId: string) => void;
};

function projectBusinessSecret(secret: SecretRequest, provider: "local" | "openbao") {
  return secret.metadata.kind !== "source-tool" && secret.vaultRef.startsWith("vault://")
    && !isDeploymentVaultReference(secret.vaultRef, provider)
    && !/^(?:harness|resource)(?:\/|$)/i.test(openBaoVaultKey(secret.vaultRef));
}

const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const reject = (code: string, status = 400) => reply({ code, error: code }, status);

export async function businessResourceRoutes(request: Request, options: BusinessResourceRoutesOptions): Promise<Response> {
  const { store, inboxId, projectScope, secretProvider = "local" } = options;
  const url = new URL(request.url);
  const operation = url.pathname.split("/").at(-1);
  if (operation === "resources" && request.method === "GET") {
    const systems = (await store.listBusinessSystems()).filter(({ status }) => status === "active");
    const activeSystems = new Set(systems.map(({ id }) => id));
    const projects = (await Promise.all(systems.map(({ id }) => store.listProjects(id)))).flat();
    const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
    const secrets = (await store.listSecretRequests()).filter((secret) => secret.status === "available" && projectBusinessSecret(secret, secretProvider) && projectNames.has(secret.projectId));
    const machines = (await Promise.all(systems.map(({ id }) => store.listBusinessUnits(id)))).flat()
      .filter((unit) => activeSystems.has(unit.businessSystemId) && unit.kind === "machine" && unit.status === "ready" && (unit.metadata.authoredMachine || unit.metadata.browserMachine));
    const accounts = (await options.browserAccounts?.() ?? []).filter((account) => account.status === undefined || account.status === "ready");
    const cursor = (item: { id: string; kind: string }) => `${item.kind}:${item.id}`;
    const after = url.searchParams.get("after") ?? "";
    const query = url.searchParams.get("q")?.trim().toLowerCase();
    const matches = [
      ...secrets.map((item) => ({ name: item.name, projectId: item.projectId, project: projectNames.get(item.projectId), purpose: item.metadata.purpose,
        ...describeBusinessResource({ id: item.id, kind: "secret", metadata: item.metadata, binding: { projectId: item.projectId } }) })),
      ...machines.map((item) => ({ name: item.name, systemId: item.businessSystemId, projectId: item.projectId, ...machineResource(item.metadata),
        ...describeBusinessResource({ id: item.id, kind: "machine", metadata: item.metadata, binding: { systemId: item.businessSystemId, ...(item.projectId && { projectId: item.projectId }), unitId: item.id } }) })),
      ...accounts.map((item) => ({ name: item.name,
        ...describeBusinessResource({ id: item.id, kind: "browser_account", provider: item.provider, authKind: item.authKind, capabilities: item.capabilities }) })),
    ].filter((item) => cursor(item) > after && (!query || Object.values(item).some((value) => typeof value === "string" && value.toLowerCase().includes(query))))
      .sort((left, right) => cursor(left) < cursor(right) ? -1 : Number(cursor(left) > cursor(right)));
    return reply({ items: matches.slice(0, 50), nextCursor: matches.length > 50 ? cursor(matches[49]) : null });
  }
  if (request.method !== "POST" || !["resolve", "bind", "revoke"].includes(operation ?? "")) return reject("RESOURCE_OPERATION_UNKNOWN", 404);
  const args = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!args || typeof args !== "object" || Array.isArray(args)) return reject("RESOURCE_REQUEST_INVALID");
  const pending = operation === "resolve" && key(args.signalId) ? await getPendingBusinessResourceSignal(store.db, args.signalId) : undefined;
  const signal = pending?.ordinary ? undefined : pending;
  const ordinary = !signal && inboxId && (operation === "bind" || (operation === "resolve" && key(args.signalId)))
    ? await store.db.query<ResourceWait>(operatorResourceWait).get(inboxId) : undefined;
  if (operation === "resolve" && !(ordinary && ordinary.id === args.signalId)
      && (!signal || signal.foreman_inbox_id !== inboxId || signal.foreman_status !== "claimed")) return reject("RESOURCE_SIGNAL_UNAVAILABLE", 409);
  const unitId = operation === "resolve" ? signal?.unit_id ?? ordinary?.unit_id : args.unitId;
  if (!key(unitId)) return reject("RESOURCE_REQUEST_INVALID");
  const unit = await store.getBusinessUnit(unitId);
  if (!unit || unit.status === "archived" || (projectScope && unit.projectId !== projectScope)
    || (operation !== "resolve" && args.systemId !== unit.businessSystemId)) return reject("RESOURCE_TARGET_UNAVAILABLE", 404);
  const name = args.name;
  const handle = args.resourceId;
  const kind = args.kind;
  if (signal && (!key(name) || !signal.names.includes(name))) return reject("RESOURCE_NAME_INVALID");
  if (signal?.operatorLogin && (name === signal.required_resource || kind !== "machine" || handle !== name)) {
    return reject("RESOURCE_REQUEST_INVALID", 409);
  }
  if (operation === "revoke") {
    if (!key(handle) || !["secret", "machine", "browser_account"].includes(String(kind))) return reject("RESOURCE_REQUEST_INVALID");
    const grants = await listBusinessResourceGrants(store.db, unitId);
    for (const grant of grants.filter((item) => item.kind === kind && item.resourceId === handle && (!name || item.name === name))) {
      const at = store.timestamp();
      await store.db.query("UPDATE business_resource_grants SET revoked_at=?,updated_at=? WHERE unit_id=? AND binding_name=? AND kind=? AND resource_id=? AND revoked_at IS NULL")
        .run(at, at, unitId, grant.name, kind, handle);
      await store.appendEvent("business.resource.revoked", { unitId, ...grant });
      if (grant.kind === "secret") await fenceGrantedCredential(store, unitId, grant.resourceId);
    }
    options.grantsChanged?.();
    return reply({ status: "revoked" });
  }
  let binding: Grant;
  if (kind === "request_human" && signal && unit.projectId && key(name)) {
    const metadata = { purpose: typeof args.purpose === "string" ? args.purpose.slice(0, 1000) : signal.detail ?? undefined };
    const existing = (await store.listSecretRequests()).find((item) => item.projectId === unit.projectId && item.name === name
      && ["requested", "available"].includes(item.status) && projectBusinessSecret(item, secretProvider));
    const item = existing ?? await store.createSecretRequest({ projectId: unit.projectId, name, vaultRef: `vault://secret/${store.uuid()}`, metadata });
    binding = { name, kind: "secret", resourceId: item.id };
  } else if (kind === "secret" && key(handle)) {
    const item = await store.getSecretRequest(handle);
    const variable = name ?? item?.name;
    if (!item || item.status !== "available" || !projectBusinessSecret(item, secretProvider) || !isBusinessCredentialName(variable) || !await options.readSecret(item.vaultRef)) return reject("RESOURCE_SECRET_UNAVAILABLE", 409);
    binding = { name: variable, kind, resourceId: handle };
  } else if (kind === "machine" && key(handle)) {
    const machine = await store.getBusinessUnit(handle);
    const system = machine && await store.getBusinessSystem(machine.businessSystemId);
    if (unit.kind !== "operator" || machine?.kind !== "machine" || machine.status !== "ready" || system?.status !== "active"
      || (!machine.metadata.authoredMachine && !machine.metadata.browserMachine)) return reject("RESOURCE_MACHINE_UNAVAILABLE", 409);
    binding = { name: key(name) ? name : `machine:${handle}`, kind, resourceId: handle };
  } else if (kind === "browser_account" && key(handle)) {
    const account = (await options.browserAccounts?.())?.find(({ id }) => id === handle);
    if (!account || (account.status && account.status !== "ready")) return reject("RESOURCE_ACCOUNT_UNAVAILABLE", 409);
    binding = { name: key(name) ? name : `browser:${handle}`, kind, resourceId: handle };
  } else {
    return reject("RESOURCE_REQUEST_INVALID");
  }
  const matched = ordinary && ordinary.unit_id === unitId && requestedBinding(ordinary, binding);
  if (operation === "resolve" && !signal && !matched) return reject("RESOURCE_REQUEST_INVALID", 409);
  if (matched && await store.db.query("SELECT 1 FROM browser_authorizations WHERE id=?").get(ordinary.id)) {
    return reject("RESOURCE_SIGNAL_UNAVAILABLE", 409);
  }
  await applyGrant(store, unitId, binding, signal?.id ?? (matched ? ordinary.id : undefined));
  options.grantsChanged?.();
  const runs = await recoverBusinessResourceWaits(store);
  for (const runId of runs) options.dispatch(runId);
  return reply({ status: kind === "request_human" && !runs.includes(signal!.run_id) ? "waiting_human" : "bound", ...binding, unitId, resumed: runs });
}

function machineResource(metadata: Record<string, unknown>) {
  const item = (metadata.browserMachine ?? metadata.authoredMachine) as Record<string, unknown>;
  return { accountId: item.accountId, usage: item.usage };
}
