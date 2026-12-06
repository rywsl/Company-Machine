import { createHash } from "node:crypto";
import type { AsyncBusinessStore } from "./async-db";
import type { MachinePostgresCreateIntent } from "./machine-postgres";
import { postgresEndpoint } from "./machine-postgres-relay";
import { assertIdentifier } from "./sql";

type Allocation = { database_name: string; role_name: string; create_database: number; create_role: number; target_digest: string };
type AdminConnection = Pick<InstanceType<typeof Bun.SQL>, "unsafe">;
type Context = { store: AsyncBusinessStore; env?: NodeJS.ProcessEnv };

async function withInstallationLock<T>(dsn: string, id: string, wait: boolean, work: (client: AdminConnection, target: string) => Promise<T>) {
  const endpoint = postgresEndpoint(dsn);
  const target = createHash("sha256").update(JSON.stringify([endpoint.host, endpoint.port, endpoint.database])).digest("hex");
  const client = new Bun.SQL(endpoint.url.href, { max: 1, idleTimeout: 0, connectionTimeout: 15 });
  try {
    const lock = await client.reserve();
    try {
      if (wait) await lock.unsafe("SELECT pg_advisory_lock(hashtext('mao_archive_install'),hashtext($1))", [id]);
      else {
        const [row] = await lock.unsafe("SELECT pg_try_advisory_lock(hashtext('mao_archive_install'),hashtext($1)) AS acquired", [id]);
        if (!row.acquired) return;
      }
      try { return await work(lock, target); }
      finally { await lock.unsafe("SELECT pg_advisory_unlock(hashtext('mao_archive_install'),hashtext($1))", [id]); }
    } finally { lock.release(); }
  } finally { await client.close(); }
}

async function settleAllocations(context: Context, client: AdminConnection, target: string, id: string) {
  const db = context.store.db;
  const rows = await db.query<Allocation>("SELECT * FROM archive_postgres_allocations WHERE installation_id=?").all(id);
  if (!rows.length) return;
  for (const row of rows) {
    const name = row.database_name;
    const role = row.role_name;
    if (row.target_digest !== target || !/^mao_mdb_[a-f0-9]{36}$/.test(name) || role !== name.replace("mao_mdb_", "mao_musr_")) {
      throw new Error("Machine PostgreSQL installation cleanup target changed");
    }
    const [existing] = await client.unsafe("SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=$1", [name]);
    if (existing && row.create_database) {
      if (existing.owner !== role) throw new Error("Machine PostgreSQL installation database owner changed");
      await client.unsafe(`DROP DATABASE ${assertIdentifier(name)}`);
    }
    if (row.create_role) await client.unsafe(`DROP ROLE IF EXISTS ${assertIdentifier(role)}`);
    await db.query("DELETE FROM archive_postgres_allocations WHERE installation_id=? AND database_name=?").run(id, row.database_name);
  }
}

export async function withManagedArchiveInstallation<T>(context: Context, id: string, work: (record?: (intent: MachinePostgresCreateIntent) => Promise<void>) => Promise<T>): Promise<T> {
  const dsn = (context.env ?? process.env).MAO_MACHINE_POSTGRES_ADMIN_DSN;
  if (!dsn) return work();
  const result = await withInstallationLock(dsn, id, true, async (client, target) => {
    await settleAllocations(context, client, target, id);
    const record = async (intent: MachinePostgresCreateIntent) => {
      await context.store.db.query("INSERT INTO archive_postgres_allocations(installation_id,database_name,role_name,create_database,create_role,target_digest) VALUES (?,?,?,?,?,?)")
        .run(id, intent.database, intent.user, Number(intent.createDatabase), Number(intent.createRole), target);
    };
    try { return { value: await work(record) }; }
    finally { await settleAllocations(context, client, target, id); }
  });
  if (!result) throw new Error("Machine PostgreSQL installation lock unavailable");
  return result.value;
}

export async function recoverManagedArchiveInstallations(context: Context) {
  const dsn = (context.env ?? process.env).MAO_MACHINE_POSTGRES_ADMIN_DSN;
  if (!dsn) return;
  const ids = await context.store.db.query<{ installation_id: string }>("SELECT DISTINCT installation_id FROM archive_postgres_allocations").all();
  for (const { installation_id: id } of ids) {
    await withInstallationLock(dsn, id, false, (client, target) => settleAllocations(context, client, target, id));
  }
}
