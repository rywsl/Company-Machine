import { createHash, createHmac } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inlineResourceConnection, resourceConnection, resourceIdentifier, resourceObject, resourceSettingName, type ResourceObject } from "./external-resource-types";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, SystemClock } from "./legacy/foundation";
import { openMachinePostgresRelay, postgresEndpoint } from "./machine-postgres-relay";
import type { MachineScope } from "./machine-development-types";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { BunPostgresStateProvider } from "./storage-bun-sql";
import { assertIdentifier } from "./sql";

export type MachinePostgresGrant = NonNullable<MachineScope["postgres"]>;
export type MachinePostgresScope = { businessSystemId: string; machineId: string };
type Database = AsyncStateDatabase | StateDatabase;
type Context = { root: string; env?: NodeJS.ProcessEnv; store?: { db: Database } };
type Relay = Awaited<ReturnType<typeof openMachinePostgresRelay>>;
type Receipt = { id: string; status: string; bindingDigest?: string; adopted?: boolean };
type PortabilityRow = { installation_id: string; source_system_id: string; results: string; resources: string };
type ResourceOwner = { machine_id: string; mode: MachinePostgresGrant["mode"] };
type RelayEntry = { systemId: string; machineId: string; grant: MachinePostgresGrant; relay: Relay };

export const managedMachinePostgresAdapter = "machine-postgresql";
export const machinePostgresSchema = `CREATE TABLE IF NOT EXISTS machine_postgres_resources (
  business_system_id VARCHAR(192) NOT NULL,
  resource_id VARCHAR(128) NOT NULL,
  machine_id VARCHAR(192) NOT NULL,
  mode VARCHAR(12) NOT NULL,
  PRIMARY KEY (business_system_id, resource_id)
);`;

const resourcesSql = "SELECT machine_id,mode FROM machine_postgres_resources WHERE business_system_id=? AND resource_id=?";
const port = 15432;
const relays = new Map<string, Set<RelayEntry>>();
const permissions = new Map<string, { grant?: MachinePostgresGrant }>();
const heartbeatMs = 30_000;
const clock = new SystemClock();

function invalid(message = "Machine 的 PostgreSQL 资源不可用") {
  return new FactoryError("MACHINE_POSTGRES_UNAVAILABLE", message);
}

function postgresEnv(context: Context) { return context.env ?? process.env; }

function gatePath(root: string, systemId: string, resourceId: string) {
  return resolve(root, "machine-postgres-cuts", createHash("sha256").update(JSON.stringify([systemId, resourceId])).digest("hex"));
}

function gated(path: string): boolean {
  try { return clock.now().getTime() - statSync(path).mtimeMs <= heartbeatMs; }
  catch (error) { return (error as { code?: string }).code !== "ENOENT"; }
}

function sameGrant(current: MachinePostgresGrant, allowed?: MachinePostgresGrant) {
  return current.mode === allowed?.mode && current.resourceId === allowed.resourceId;
}

export async function machinePostgresHostBinding(context: Context, systemId: string, resourceId: string, adapter = "postgresql") {
  const path = postgresEnv(context).MAO_BUSINESS_RESOURCE_CONFIG;
  if (!path) return;
  const config = resourceObject(JSON.parse(await readFile(path, "utf8")));
  if (config?.format !== "mao.business-resource-config/1") throw invalid();
  const bindings = resourceObject(config.bindings);
  const system = bindings && Object.hasOwn(bindings, systemId) ? resourceObject(bindings[systemId]) : undefined;
  const binding = system && Object.hasOwn(system, resourceId) ? resourceObject(system[resourceId]) : undefined;
  if (binding?.adapter === adapter) return binding;
}

async function installed(db: Database | undefined, systemId: string, id: string) {
  if (!db) return;
  const row = await db.query<PortabilityRow>("SELECT installation_id,source_system_id,results,resources FROM archive_resource_installations WHERE business_system_id=?").get(systemId);
  if (!row) return;
  const resource = (JSON.parse(row.resources) as Array<{ id: string; adapter: string }>).find((value) => value.id === id);
  if (!resource) return;
  const result = (JSON.parse(row.results) as Receipt[]).find((value) => value.id === id);
  return { ...row, adapter: resource.adapter, ready: result?.status === "restored", bindingDigest: result?.bindingDigest, adopted: result?.adopted };
}

export type MachinePostgresCreateIntent = { database: string; user: string; createDatabase: boolean; createRole: boolean };
export type BeforeMachinePostgresCreate = (intent: MachinePostgresCreateIntent) => Promise<void>;

async function provision(endpoint: ReturnType<typeof postgresEndpoint>, user: string, password: string, database: string, create: boolean, beforeCreate?: BeforeMachinePostgresCreate) {
  const client = new Bun.SQL(endpoint.url.href, { max: 1, connectionTimeout: 15 });
  try {
    // The only connection in this pool retains the database-local advisory lock.
    const identity = [database];
    await client.unsafe("SELECT pg_advisory_lock(hashtext('mao_machine_postgres'),hashtext($1))", identity);
    try {
      const [owner] = await client.unsafe("SELECT r.rolname FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=$1", identity) as Array<{ rolname: string }>;
      if (owner && owner.rolname !== user) throw invalid();
      const [role] = await client.unsafe("SELECT rolcanlogin FROM pg_roles WHERE rolname=$1", [user]) as Array<{ rolcanlogin: boolean }>;
      if (!create) {
        if (!owner || !role?.rolcanlogin) throw invalid("已分配的 Machine PostgreSQL 数据库不可用");
        return;
      }
      if (!role || !owner) await beforeCreate?.({ database, user, createDatabase: !owner, createRole: !role });
      if (!role) {
        const [{ definition }] = await client.unsafe<{ definition: string }>("SELECT quote_literal($1::text) AS definition", [password]);
        await client.unsafe(`CREATE ROLE ${assertIdentifier(user)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${definition}`);
      }
      else if (!role.rolcanlogin) throw invalid();
      if (!owner) {
        await client.unsafe(`CREATE DATABASE ${assertIdentifier(database)} WITH TEMPLATE template0 OWNER ${assertIdentifier(user)} ALLOW_CONNECTIONS false`);
      }
      await client.unsafe(`REVOKE ALL ON DATABASE ${assertIdentifier(database)} FROM PUBLIC`);
      await client.unsafe(`ALTER DATABASE ${assertIdentifier(database)} ALLOW_CONNECTIONS true`);
    } finally {
      await client.unsafe("SELECT pg_advisory_unlock(hashtext('mao_machine_postgres'),hashtext($1))", identity);
    }
  } finally { await client.close(); }
}

export function managedMachinePostgresDigest(settings: ResourceObject): string {
  return digestBytes(canonicalBytes({ mode: settings.mode, database: settings.database }));
}

export async function managedMachinePostgresSettings(context: Context, systemId: string, resourceId: string, installationId?: string,
  options: { readOnly?: boolean; expectedBinding?: string; beforeCreate?: BeforeMachinePostgresCreate } = {}): Promise<ResourceObject | undefined> {
  const env = postgresEnv(context);
  const adminDsn = env.MAO_MACHINE_POSTGRES_ADMIN_DSN;
  const key = Buffer.from(env.MAO_MACHINE_POSTGRES_KEY ?? "", "base64");
  if (!adminDsn || key.length < 32) return;
  const endpoint = postgresEndpoint(adminDsn);
  const identity = JSON.stringify([systemId, resourceIdentifier(resourceId), installationId ?? null]);
  const shortHash = createHmac("sha256", key).update("identity" + identity).digest("hex").slice(0, 36);
  const database = "mao_mdb_" + shortHash;
  const user = "mao_musr_" + shortHash;
  const password = createHmac("sha256", key).update("password" + identity).digest("base64url");
  if (options.expectedBinding && managedMachinePostgresDigest({ mode: "native-database", database }) !== options.expectedBinding) throw invalid();
  await provision(endpoint, user, password, database, !options.readOnly, options.beforeCreate);
  endpoint.url.username = user;
  endpoint.url.password = password;
  endpoint.url.pathname = "/" + database;
  return { mode: "native-database", database,
    [resourceConnection]: { dsn: endpoint.url.href, signingKey: env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY },
    ...(env.MAO_MACHINE_POSTGRES_DUMP_COMMAND ? { dumpCommand: JSON.parse(env.MAO_MACHINE_POSTGRES_DUMP_COMMAND) } : {}),
    ...(env.MAO_MACHINE_POSTGRES_RESTORE_COMMAND ? { restoreCommand: JSON.parse(env.MAO_MACHINE_POSTGRES_RESTORE_COMMAND) } : {}),
  };
}

export async function verifyMachinePostgresRuntime(dsn: string) {
  const endpoint = postgresEndpoint(dsn);
  const client = new BunPostgresStateProvider({ dsn: endpoint.url.href, max: 1, connectionTimeout: 15 });
  try {
    const [role] = await client.query<{ safe: boolean }>(`SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid) AS safe FROM pg_roles WHERE rolname=current_user`);
    if (role?.safe !== true) throw invalid("Machine 的 PostgreSQL 账号必须是独立的低权限账号");
  } finally { await client.close(); }
}

export async function adoptedMachinePostgresSettings(context: Context, systemId: string, id: string, expectedDigest?: string) {
  const binding = await machinePostgresHostBinding(context, systemId, id, managedMachinePostgresAdapter);
  const target = resourceObject(binding?.target);
  if (target?.adoptExisting !== true || target.mode !== "native-database") return;
  const runtime = resourceObject(binding?.targetRuntime);
  const env = postgresEnv(context);
  const targetDsn = env[resourceSettingName(target.dsnEnv)];
  const runtimeDsn = runtime && env[resourceSettingName(runtime.dsnEnv)];
  if (!targetDsn || !runtimeDsn) throw invalid("请配置受管 PostgreSQL 的目标环境和运行绑定");
  const archiveEndpoint = postgresEndpoint(targetDsn);
  const runtimeEndpoint = postgresEndpoint(runtimeDsn);
  const identity = (endpoint: ReturnType<typeof postgresEndpoint>) => [endpoint.host.toLowerCase(), endpoint.port, endpoint.database];
  if (JSON.stringify(identity(archiveEndpoint)) !== JSON.stringify(identity(runtimeEndpoint))) {
    throw invalid("Machine PostgreSQL 运行绑定和归档目标必须使用同一数据库");
  }
  const bindingDigest = digestBytes(canonicalBytes([identity(archiveEndpoint), archiveEndpoint.user, runtimeEndpoint.user,
    archiveEndpoint.sslmode, runtimeEndpoint.sslmode]));
  if (expectedDigest && expectedDigest !== bindingDigest) throw invalid("Machine PostgreSQL 的目标绑定已变更");
  return {
    bindingDigest,
    runtimeDsn: runtimeEndpoint.url.href,
    settings: { ...target, [resourceConnection]: { dsn: archiveEndpoint.url.href, signingKey: env.MAO_MACHINE_POSTGRES_ARCHIVE_KEY },
      ...(env.MAO_MACHINE_POSTGRES_DUMP_COMMAND ? { dumpCommand: JSON.parse(env.MAO_MACHINE_POSTGRES_DUMP_COMMAND) } : {}) },
  };
}

async function resolveRuntimeDsn(context: Context, scope: MachinePostgresScope, grant: MachinePostgresGrant, known: boolean) {
  const id = resourceIdentifier(grant.resourceId);
  const installation = await installed(context.store?.db, scope.businessSystemId, id);
  if (installation && !installation.ready) throw invalid("Machine 的 PostgreSQL 资源仍在待绑定状态");
  if (grant.mode === "managed") {
    if (installation && installation.adapter !== managedMachinePostgresAdapter) throw invalid();
    if (installation?.adopted) {
      const adopted = await adoptedMachinePostgresSettings(context, installation.source_system_id, id, installation.bindingDigest);
      if (!adopted) throw invalid("受管 Machine PostgreSQL 的目标绑定不可用");
      return adopted.runtimeDsn;
    }
    const settings = await managedMachinePostgresSettings(context, installation?.source_system_id ?? scope.businessSystemId, id, installation?.installation_id,
      { readOnly: !!installation || known, expectedBinding: installation?.bindingDigest });
    const dsn = settings && inlineResourceConnection(settings)?.dsn;
    if (!dsn) throw invalid("请在宿主配置 Machine PostgreSQL 分配服务");
    return dsn;
  }
  if (grant.mode !== "binding" || installation && installation.adapter !== "postgresql") throw invalid();
  const home = await machinePostgresHostBinding(context, scope.businessSystemId, id);
  const previous = installation && !home && await machinePostgresHostBinding(context, installation.source_system_id, id);
  // A pre-bound resource uses a separate restricted login from the archive reader or restorer.
  const binding = resourceObject(home?.runtime ?? (previous ? previous.targetRuntime : undefined));
  const dsn = binding && postgresEnv(context)[resourceSettingName(binding.dsnEnv)];
  if (!dsn) throw invalid("请在宿主配置此 Machine 的 PostgreSQL 运行绑定");
  return dsn;
}

async function register(db: Database | undefined, scope: MachinePostgresScope, grant: MachinePostgresGrant) {
  if (!db) return;
  const args = [scope.businessSystemId, grant.resourceId];
  let owner = await db.query<ResourceOwner>(resourcesSql).get(...args);
  if (!owner) {
    try { await db.query("INSERT INTO machine_postgres_resources(business_system_id,resource_id,machine_id,mode) VALUES (?,?,?,?)")
      .run(...args, scope.machineId, grant.mode); }
    catch (error) {
      owner = await db.query<ResourceOwner>(resourcesSql).get(...args);
      if (!owner) throw error;
    }
  }
  if (owner && (owner.machine_id !== scope.machineId || owner.mode !== grant.mode)) throw invalid("此数据库资源已绑定到其他 Machine 或绑定模式");
}

export async function drainMachinePostgres(dsn: string) {
  const client = new BunPostgresStateProvider({ dsn, max: 1, connectionTimeout: 15 });
  const deadline = clock.monotonic() + 12;
  try {
    while (clock.monotonic() < deadline) {
      const [result] = await client.query<{ active: boolean }>(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND usename=current_user AND pid<>pg_backend_pid() AND backend_type='client backend') AS active`);
      if (!result?.active) return;
      await clock.sleep(0.1);
    }
    throw invalid("Machine 的 PostgreSQL 会话尚未结束，无法封存");
  } finally { await client.close(); }
}

export async function drainPreboundMachinePostgres(context: Context, systemId: string, resourceId: string) {
  const connection = await resolveRuntimeDsn(context, { businessSystemId: systemId, machineId: "" }, { mode: "binding", resourceId }, true);
  await drainMachinePostgres(connection);
}

export class MachinePostgres {
  private readonly rootKey: string;

  constructor(private readonly context: Context) { this.rootKey = resolve(context.root); }

  private permissionKey(machineId: string) { return JSON.stringify([this.rootKey, machineId]); }

  async connect(scope: MachinePostgresScope, grant: MachinePostgresGrant, guestPort = port) {
    const path = gatePath(this.rootKey, scope.businessSystemId, grant.resourceId);
    const cutActive = () => gated(path);
    const permissionKey = this.permissionKey(scope.machineId);
    const permissionAtStart = permissions.get(permissionKey);
    if (cutActive()) throw invalid("正在封存 Machine 的 PostgreSQL 数据");
    if (!Number.isInteger(guestPort) || guestPort < 1 || guestPort > 65535) throw invalid();
    try {
      const owner = await this.context.store?.db.query<ResourceOwner>(resourcesSql).get(scope.businessSystemId, grant.resourceId);
      if (owner && (owner.machine_id !== scope.machineId || owner.mode !== grant.mode)) throw invalid("此数据库资源已绑定到其他 Machine 或绑定模式");
      const dsn = await resolveRuntimeDsn(this.context, scope, grant, !!owner);
      await verifyMachinePostgresRuntime(dsn);
      await register(this.context.store?.db, scope, grant);
      const relay = await openMachinePostgresRelay(dsn, guestPort, cutActive);
      if (cutActive()) {
        await relay.close();
        throw invalid("正在封存 Machine 的 PostgreSQL 数据");
      }
      const permission = permissions.get(permissionKey);
      if (permission !== permissionAtStart && !sameGrant(grant, permission?.grant)) {
        await relay.close();
        throw invalid("Machine 的 PostgreSQL 授权已经变更");
      }
      const entry = { systemId: scope.businessSystemId, machineId: scope.machineId, grant, relay };
      const running = relays.get(this.rootKey) ?? new Set();
      relays.set(this.rootKey, running);
      running.add(entry);
      return { env: relay.env, tcpForward: relay.tcpForward, async close() {
        running.delete(entry);
        await relay.close();
      } };
    } catch (error) {
      if (error instanceof FactoryError) throw error;
      // Driver errors can include connection details and must stay inside the host.
      throw invalid();
    }
  }

  async retain(machineId: string, grant?: MachinePostgresGrant) {
    permissions.set(this.permissionKey(machineId), { grant });
    const running = relays.get(this.rootKey);
    if (!running) return;
    await Promise.all([...running].filter((entry) => entry.machineId === machineId && !sameGrant(entry.grant, grant)).map(async (entry) => {
      running.delete(entry);
      await entry.relay.close();
    }));
  }

  revoke(machineId: string) { return this.retain(machineId); }
}

export async function machinePostgresDeclarations(db: Database, systemId: string) {
  const rows = await db.query<{ resource_id: string; mode: MachinePostgresGrant["mode"] }>(
    "SELECT resource_id,mode FROM machine_postgres_resources WHERE business_system_id=? ORDER BY resource_id").all(systemId);
  return rows.map(({ resource_id, mode }) => ({ id: resource_id, adapter: mode === "managed" ? managedMachinePostgresAdapter : "postgresql", required: true, dependsOn: [] }));
}

export async function withMachinePostgresCut<T>(root: string, systemId: string, ids: readonly string[], work: () => Promise<T>): Promise<T> {
  const resources = [...new Set(ids)].sort();
  const next = (index: number): Promise<T> => index === resources.length ? work()
    : withPostgresResourceCut(root, systemId, resources[index], () => next(index + 1));
  return next(0);
}

async function withPostgresResourceCut<T>(root: string, systemId: string, resourceId: string, work: () => Promise<T>): Promise<T> {
  const rootKey = resolve(root);
  const marker = gatePath(rootKey, systemId, resourceId);
  await mkdir(dirname(marker), { recursive: true });
  let lock;
  try { lock = await open(marker, "wx"); }
  catch (error) {
    if ((error as { code?: string }).code !== "EEXIST" || gated(marker)) throw invalid("此业务正在进行另一次 PostgreSQL 数据封存");
    await unlink(marker);
    lock = await open(marker, "wx");
  }
  const touch = async () => { const now = clock.now(); await lock.utimes(now, now); };
  const heartbeat = setInterval(() => { void touch().catch(() => undefined); }, heartbeatMs / 3);
  (heartbeat as unknown as { unref(): void }).unref();
  const resources = [...(relays.get(rootKey) ?? [])].filter((entry) => entry.systemId === systemId && entry.grant.resourceId === resourceId);
  try {
    for (const entry of resources) entry.relay.setPaused(true);
    // Other processes on the same factory see the marker before opening or
    // forwarding a login. Allow one poll interval for existing sockets.
    await clock.sleep(0.15);
    return await work();
  } finally {
    clearInterval(heartbeat);
    try { await lock.close(); await unlink(marker); }
    finally {
      for (const entry of resources) entry.relay.setPaused(false);
    }
  }
}
