// @external-acceptance-file
import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { AsyncBusinessStore } from "../src/async-db";
import { recoverManagedArchiveInstallations, withManagedArchiveInstallation } from "../src/archive-postgres-install";
import { rebindArchiveResources } from "../src/archive-workflow";
import { acceptAsyncBusinessSystem } from "../src/async-portability";
import { importBusinessBundleFile, writeBusinessBundleDirectory, writeBusinessBundleFile } from "../src/business-bundle";
import { captureExternalResources, restoreExternalResources, withExternalArchiveCut } from "../src/external-archive";
import { inlineResourceConnection } from "../src/external-resource-types";
import { MachineDevelopment, type MachineDevelopmentRecord } from "../src/machine-development";
import { machinePostgresDeclarations, MachinePostgres, managedMachinePostgresSettings } from "../src/machine-postgres";
import { openMachinePostgresRelay } from "../src/machine-postgres-relay";
import { localMachineDatabase } from "../src/machine-local";
import { createAsyncStorageProviders } from "../src/storage-factory";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";

const integrationDsn = process.env.MAO_TEST_MACHINE_POSTGRES_DSN;

if (integrationDsn) test("failed PostgreSQL installs compensate new allocations and recover interrupted cleanup", { timeout: 40_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-pg-install-"));
  const env = { MAO_MACHINE_POSTGRES_ADMIN_DSN: integrationDsn, MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64") };
  const context = await factoryFixture(root, env);
  const admin = new Bun.SQL(integrationDsn, { max: 1 });
  const id = randomUUID();
  const created: string[] = [];
  let held: InstanceType<typeof Bun.SQL> | undefined;
  try {
    const attempt = () => withManagedArchiveInstallation(context, id, async beforeCreate => {
      for (const resource of ["first", "second"]) {
        const config = await managedMachinePostgresSettings(context, "orders", resource, id, { beforeCreate });
        created.push(String(config!.database));
        if (resource === "first" && !held) {
          held = new Bun.SQL(inlineResourceConnection(config!)!.dsn, { max: 1, idleTimeout: 0 });
          await held.unsafe("SELECT 1");
        }
      }
      throw new Error("business installation failed");
    });
    await expect(attempt()).rejects.toThrow();
    await held?.close();
    await recoverManagedArchiveInstallations(context);
    await recoverManagedArchiveInstallations(context);
    expect(await context.store.db.query("SELECT * FROM archive_postgres_allocations WHERE installation_id=?").all(id)).toHaveLength(0);
    for (const name of created) {
      expect(await admin.unsafe("SELECT datname FROM pg_database WHERE datname=$1", [name])).toHaveLength(0);
      expect(await admin.unsafe("SELECT rolname FROM pg_roles WHERE rolname=$1", [name.replace("mao_mdb_", "mao_musr_")])).toHaveLength(0);
    }
    await expect(attempt()).rejects.toThrow("business installation failed");
    expect(created.slice(2)).toEqual(created.slice(0,2));
  } finally {
    await held?.close();
    await recoverManagedArchiveInstallations(context);
    await admin.close();
    await context.close();
    await rm(root, {recursive:true,force:true});
  }
});

function relayUrl(connection: Awaited<ReturnType<MachinePostgres["connect"]>>) {
  const result = new URL(connection.env.DATABASE_URL);
  result.port = String(connection.tcpForward.hostPort);
  return result;
}

function probe(port: number, startup?: Uint8Array) {
  return new Promise<string>((resolve) => {
    const client = createConnection({ host: "127.0.0.1", port });
    const chunks: Uint8Array[] = [];
    client.once("error", () => resolve("closed"));
    client.once("close", () => resolve(Buffer.concat(chunks).toString()));
    client.on("data", (value) => chunks.push(value));
    client.once("connect", () => {
      if (startup) client.write(startup);
      else { resolve("open"); client.destroy(); }
    });
    client.setTimeout(2_000, () => client.destroy());
  });
}

function startup(user: string, database: string) {
  const parameters = Buffer.from(`user\0${user}\0database\0${database}\0\0`);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(parameters.length + 8, 0);
  header.writeUInt32BE(196608, 4);
  return Buffer.concat([header, parameters]);
}

test("Machine PostgreSQL rejects an unapproved database and stops accepting connections at archive cut and revoke", async () => {
  let gated = false;
  const relay = await openMachinePostgresRelay("postgres://machine:fixture@127.0.0.1:1/orders?sslmode=disable", 15432, () => gated);
  try {
    const local = localMachineDatabase(relay);
    expect(new URL(local.DATABASE_URL).port).toBe(String(relay.tcpForward.hostPort));
    expect(() => localMachineDatabase({...relay,tcpForward:{...relay.tcpForward}})).toThrow();
    expect(() => localMachineDatabase({...relay,env:{DATABASE_URL:"postgres://example.org:15432/orders"}})).toThrow();
    expect(await probe(relay.tcpForward.hostPort, startup("machine", "other"))).toContain("28000");
    expect(await probe(relay.tcpForward.hostPort, startup("another", "orders"))).toContain("28000");
    gated = true;
    expect(await probe(relay.tcpForward.hostPort, startup("machine", "orders"))).toContain("57P03");
  } finally { await relay.close(); }
  expect(await probe(relay.tcpForward.hostPort)).toBe("closed");
});

async function factoryFixture(root: string, env: NodeJS.ProcessEnv) {
  await mkdir(root, { recursive: true });
  const storage = createAsyncStorageProviders({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root } });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const context = { root, env, blob: storage.blob, secret: storage.secret, store };
  const development = new MachineDevelopment({ ...context, publish: async (candidate) => ({
    imageDigest: candidate.expectedImageDigest ?? `sha256:${candidate.commit.padEnd(64, "0")}`,
    activate: () => {}, discard: async () => {},
  }) });
  return { ...context, development, postgres: new MachinePostgres(context), async close() { await store.close(); await storage.state.close(); } };
}

if (integrationDsn) test("Business Bundle restores a Web Machine Git release and its PostgreSQL data into a separate factory", { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-bundle-pg-"));
  const env = { ...process.env, MAO_MACHINE_POSTGRES_ADMIN_DSN: integrationDsn,
    MAO_MACHINE_POSTGRES_ARCHIVE_KEY: randomBytes(32).toString("base64") };
  const source = await factoryFixture(join(root, "source"), { ...env, MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64") });
  const target = await factoryFixture(join(root, "target"), { ...env, MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64") });
  const third = await factoryFixture(join(root, "third"), { ...env, MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64") });
  const grant = { mode: "managed", resourceId: "orders-db" } as const;
  const scope = { path: "/orders", onManagementPort: true, access: "machine", publishers: [], postgres: grant };
  const admin = new Bun.SQL(integrationDsn, { max: 1 });
  const databases: URL[] = [];
  const exportBundle = async (from: typeof source, id: string, archiveName: string) => {
    const folder = join(root, archiveName);
    const zip = join(root, archiveName + ".zip");
    const manifest = await writeBusinessBundleDirectory(from, [{ id }], folder, { includeSensitive: ["*"] });
    await writeBusinessBundleFile(zip, folder, manifest);
    return zip;
  };
  const install = async (to: typeof target, id: string, installationId: string, zip: string) => {
    const { systems: [system] } = await importBusinessBundleFile(to, zip, undefined, installationId);
    const settings = await managedMachinePostgresSettings(to, id, grant.resourceId, installationId, { readOnly: true });
    databases.push(new URL(inlineResourceConnection(settings!)!.dsn));
    await acceptAsyncBusinessSystem(to.store, system.id, to.secret, async () => ({ admitted: 0 }));
    return system.id;
  };
  try {
    const system = await source.store.createBusinessSystem({ name: "Orders factory" });
    const actor = { role: "foreman", id: "source-foreman", businessSystemId: system.id } as const;
    const result = await source.development.execute("machine.dev.create", { name: "Orders website" }, actor) as MachineDevelopmentRecord;
    const args = { machineId: result.machineId };
    const workspace = { root: join(source.root, "workspace"), container: false };
    await mkdir(workspace.root);
    await writeFile(join(workspace.root, "main.ts"), "export const release = 'first';\n");
    const first = await source.development.execute("machine.dev.commit", { ...args, workspaceDir: ".", expectedHead: null, message: "first" }, actor, workspace) as { commit: string };
    await source.development.execute("machine.dev.branch", { ...args, branch: "original", from: first.commit }, actor);
    await writeFile(join(workspace.root, "main.ts"), "export const release = 'second';\n");
    const second = await source.development.execute("machine.dev.commit", { ...args, workspaceDir: ".", expectedHead: first.commit, message: "second" }, actor, workspace) as { commit: string };
    const request = await source.development.execute("machine.dev.request", { ...args, scope, reason: "Publish orders" }, actor) as MachineDevelopmentRecord;
    await source.development.execute("machine.dev.decide", { ...args, decision: "approve", requestId: request.state.pending!.id, reason: "Approve orders" }, actor);
    const published = await source.development.execute("machine.dev.publish", args, actor) as MachineDevelopmentRecord;
    expect(published.state.active?.commit).toBe(second.commit);
    const sourceBinding = await source.postgres.connect({ machineId: result.machineId, businessSystemId: system.id }, grant);
    const settings = await managedMachinePostgresSettings(source, system.id, grant.resourceId, undefined, { readOnly: true });
    databases.push(new URL(inlineResourceConnection(settings!)!.dsn));
    const sourceSql = new Bun.SQL(relayUrl(sourceBinding).href, { max: 1 });
    try {
      await sourceSql.unsafe("CREATE TABLE orders (id integer PRIMARY KEY, label text NOT NULL)");
      await sourceSql.unsafe("INSERT INTO orders VALUES (1, 'before export')");
      const [before] = await sourceSql.unsafe("SELECT pg_backend_pid() AS pid");
      const shareDirectory = join(root, "orders-share");
      const share = join(root, "orders-share.zip");
      const includeSensitive = ["platform", "platform/continuity"];
      const manifest = await writeBusinessBundleDirectory(source, [{ id: system.id }], shareDirectory, { includeSensitive });
      expect(await sourceSql.unsafe("SELECT pg_backend_pid() AS pid")).toEqual([before]);
      await writeBusinessBundleFile(share, shareDirectory, manifest);
      const { systems: [shareSystem] } = await importBusinessBundleFile(target, share, undefined, "orders-share");
      const config = join(target.root, "orders-adoption.json");
      await writeFile(config, JSON.stringify({ format: "mao.business-resource-config/1", bindings: { [system.id]: {
        [grant.resourceId]: { adapter: "machine-postgresql", target: { mode: "native-database", adoptExisting: true, dsnEnv: "ORDERS_TARGET" },
          targetRuntime: { dsnEnv: "ORDERS_RUNTIME" } },
      } } }));
      const adoptedEnv = { ...target.env, MAO_BUSINESS_RESOURCE_CONFIG: config,
        ORDERS_TARGET: databases[0].href, ORDERS_RUNTIME: databases[0].href };
      await expect(rebindArchiveResources(shareSystem.id, { ...target, env: { ...adoptedEnv, ORDERS_RUNTIME: integrationDsn } }))
        .rejects.toThrow("必须使用同一数据库");
      expect(await rebindArchiveResources(shareSystem.id, { ...target, env: adoptedEnv })).toMatchObject([{ status: "restored", adopted: true }]);
      const adoptedMachine = (await target.development.list(shareSystem.id))[0];
      const adoptedRuntime = new MachinePostgres({ ...target, env: adoptedEnv });
      const connection = await adoptedRuntime.connect({ machineId: adoptedMachine.machineId, businessSystemId: shareSystem.id }, grant);
      const adoptedSql = new Bun.SQL(relayUrl(connection).href, { max: 1 });
      try { expect(await adoptedSql.unsafe("SELECT * FROM orders")).toEqual([{ id: 1, label: "before export" }]); }
      finally { await adoptedSql.close(); await connection.close(); }
    } finally { await sourceSql.close(); }
    const bundle = await exportBundle(source, system.id, "orders-import");
    const allocatedNames = () => admin.unsafe(`SELECT datname AS name FROM pg_database WHERE datname ~ '^mao_mdb_[0-9a-f]{36}$'
      UNION ALL SELECT rolname FROM pg_roles WHERE rolname ~ '^mao_musr_[0-9a-f]{36}$' ORDER BY name`);
    const initialAllocations = await allocatedNames();
    const initialSystems = await target.store.listBusinessSystems();
    await target.store.db.query(`CREATE TRIGGER reject_wrong_signature_allocation BEFORE INSERT ON archive_postgres_allocations
      WHEN NEW.installation_id='orders-wrong-signature' BEGIN SELECT RAISE(ABORT, 'Allocation attempted before signature verification'); END`).run();
    try {
      const wrongKey = { ...target, env: { ...target.env, MAO_MACHINE_POSTGRES_ARCHIVE_KEY: randomBytes(32).toString("base64") } };
      await expect(importBusinessBundleFile(wrongKey, bundle, undefined, "orders-wrong-signature"))
        .rejects.toThrow("PostgreSQL native archive trust binding is missing");
    } finally { await target.store.db.query("DROP TRIGGER reject_wrong_signature_allocation").run(); }
    expect(await target.store.listBusinessSystems()).toEqual(initialSystems);
    for (const table of ["archive_import_receipts", "archive_resource_installations"]) {
      expect(await target.store.db.query(`SELECT installation_id FROM ${table} WHERE installation_id=?`).all("orders-wrong-signature")).toHaveLength(0);
    }
    expect(await allocatedNames()).toEqual(initialAllocations);
    const importedId = await install(target, system.id, "orders-import", bundle);
    await sourceBinding.close();
    expect(importedId).not.toBe(system.id);
    const [restored] = await target.development.list(importedId);
    expect(restored.machineId).not.toBe(result.machineId);
    expect(restored.state.approval).toBeUndefined();
    expect(restored.state.active).toBeUndefined();
    expect(restored.state.restored).toMatchObject({ commit: second.commit, imageDigest: published.state.active!.imageDigest });
    const importedActor = { ...actor, id: "target-foreman", businessSystemId: importedId };
    await target.development.execute("machine.dev.checkout", { machineId: restored.machineId, workspaceDir: "old", ref: "original" }, importedActor, workspace);
    expect(await readFile(join(workspace.root, "old", "main.ts"), "utf8")).toContain("'first'");
    const adopted = await target.development.execute("machine.dev.request", { machineId: restored.machineId, scope, reason: "Bind restored route" }, importedActor) as MachineDevelopmentRecord;
    await target.development.execute("machine.dev.decide", { machineId: restored.machineId, decision: "approve", requestId: adopted.state.pending!.id, reason: "Approve target" }, importedActor);
    await target.development.execute("machine.dev.publish", { machineId: restored.machineId, commit: second.commit }, importedActor);
    const binding = await target.postgres.connect({ machineId: restored.machineId, businessSystemId: importedId }, grant);
    const targetSql = new Bun.SQL(relayUrl(binding).href, { max: 1 });
    try {
      expect(await targetSql.unsafe("SELECT * FROM orders ORDER BY id")).toEqual([{ id: 1, label: "before export" }]);
      await targetSql.unsafe("INSERT INTO orders VALUES (2, 'after import')");
    } finally { await targetSql.close(); await binding.close(); }
    const migratedBundle = await exportBundle(target, importedId, "orders-second-import");
    const thirdId = await install(third, importedId, "orders-second-import", migratedBundle);
    const last = new Bun.SQL(databases.at(-1)!.href, { max: 1 });
    try { expect(await last.unsafe("SELECT * FROM orders ORDER BY id")).toEqual([{ id: 1, label: "before export" }, { id: 2, label: "after import" }]); }
    finally { await last.close(); }
    const [lastRelease] = await third.development.list(thirdId);
    expect(lastRelease.state.approval).toBeUndefined();
    expect(lastRelease.state.restored?.commit).toBe(second.commit);
  } finally {
    for (const url of databases) {
      const name = url.pathname.slice(1);
      if (/^mao_mdb_[0-9a-f]{36}$/.test(name) && /^mao_musr_[0-9a-f]{36}$/.test(url.username)) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.unsafe(`DROP ROLE IF EXISTS ${url.username}`);
      }
    }
    await admin.close();
    await Promise.all([source, target, third].map((factory) => factory.close()));
    await rm(root, { recursive: true, force: true });
  }
});

if (integrationDsn) test("Machine PostgreSQL confines native connections and migrates tables and transactions through the resource archive", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-postgres-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-machine-postgres-target-"));
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const env = { ...process.env, MAO_MACHINE_POSTGRES_ADMIN_DSN: integrationDsn,
    MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64"), MAO_MACHINE_POSTGRES_ARCHIVE_KEY: randomBytes(32).toString("base64") };
  const targetEnv = { ...env, MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64") };
  const storage = createAsyncStorageProviders({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root } });
  const systemId = "orders-" + randomUUID();
  const scope = { businessSystemId: systemId, machineId: "orders" };
  const grant = { mode: "managed", resourceId: "orders" } as const;
  const service = new MachinePostgres({ root, env, store });
  const provisioned: URL[] = [];
  const admin = new Bun.SQL(integrationDsn!, { max: 1 });
  try {
    const sourceSettings = await managedMachinePostgresSettings({ root, env }, systemId, grant.resourceId);
    const sourceUrl = new URL(inlineResourceConnection(sourceSettings!)!.dsn);
    provisioned.push(sourceUrl);
    const connection = await service.connect(scope, grant);
    const sql = new Bun.SQL(relayUrl(connection).href, { max: 1, connectionTimeout: 2 });
    await sql.unsafe("CREATE TABLE orders (id integer PRIMARY KEY, label text NOT NULL)");
    await sql.unsafe("BEGIN");
    await sql.unsafe("INSERT INTO orders VALUES (1, 'first')");
    await sql.unsafe("COMMIT");
    await sql.unsafe("BEGIN");
    await sql.unsafe("INSERT INTO orders VALUES (2, 'rolled-back')");
    await sql.unsafe("ROLLBACK");
    expect(await probe(connection.tcpForward.hostPort, startup(sourceUrl.username, "postgres"))).toContain("28000");
    await expect(service.connect({ ...scope, machineId: "unrelated" }, grant)).rejects.toHaveProperty("code", "MACHINE_POSTGRES_UNAVAILABLE");
    expect(await machinePostgresDeclarations(store.db, systemId)).toEqual([{ id: "orders", adapter: "machine-postgresql", required: true, dependsOn: [] }]);
    const otherGrant = { mode: "managed", resourceId: "other-orders" } as const;
    const otherSettings = await managedMachinePostgresSettings({ root, env }, systemId, otherGrant.resourceId);
    provisioned.push(new URL(inlineResourceConnection(otherSettings!)!.dsn));
    const otherConnection = await service.connect(scope, otherGrant);
    const otherSql = new Bun.SQL(relayUrl(otherConnection).href, { max: 1 });
    const idle = new Bun.SQL(relayUrl(connection).href, { max: 1 });
    const rollback = new Bun.SQL(relayUrl(connection).href, { max: 1 });
    const document: Record<string, unknown> = { system: { id: systemId } };
    try {
      await idle.unsafe("SELECT 1");
      const [before] = await otherSql.unsafe("SELECT pg_backend_pid() AS pid");
      await sql.unsafe("BEGIN");
      await sql.unsafe("INSERT INTO orders VALUES (4, 'committed during export')");
      await rollback.unsafe("BEGIN");
      await rollback.unsafe("INSERT INTO orders VALUES (5, 'rolled back during export')");
      await withExternalArchiveCut(systemId, { root, env }, async () => {
        await expect(service.connect(scope, grant)).rejects.toHaveProperty("code", "MACHINE_POSTGRES_UNAVAILABLE");
        expect(await otherSql.unsafe("SELECT pg_backend_pid() AS pid")).toEqual([before]);
        const capture = captureExternalResources(document, { root, env, ...storage, store, includeSensitive: ["external/orders"] });
        await Promise.all([capture, sql.unsafe("COMMIT"), rollback.unsafe("ROLLBACK")]);
      }, [grant.resourceId]);
      expect(await otherSql.unsafe("SELECT pg_backend_pid() AS pid")).toEqual([before]);
    } finally { await Promise.all([sql.close(), rollback.close(), idle.close(), otherSql.close(), otherConnection.close()]); }
    expect(document.externalResources).toMatchObject([{ id: "orders", status: "included" }, { id: "other-orders", status: "omitted" }]);
    const targetSettings = await managedMachinePostgresSettings({ root: targetRoot, env: targetEnv }, systemId, grant.resourceId, "first-import");
    const targetUrl = new URL(inlineResourceConnection(targetSettings!)!.dsn);
    provisioned.push(targetUrl);
    expect(targetUrl.pathname).not.toBe(sourceUrl.pathname);
    const targetContext = { root: targetRoot, env: targetEnv, blob: storage.blob, installationId: "first-import" };
    const restored = await restoreExternalResources(document, targetContext);
    expect(restored[0].status).toBe("restored");
    expect(await restoreExternalResources(document, targetContext)).toEqual(restored);
    const restoredSql = new Bun.SQL(targetUrl.href, { max: 1 });
    try {
      expect(await restoredSql.unsafe("SELECT * FROM orders ORDER BY id")).toEqual([{ id: 1, label: "first" }, { id: 4, label: "committed during export" }]);
      await restoredSql.unsafe("INSERT INTO orders VALUES (3, 'after import')");
    } finally { await restoredSql.close(); }
    // Provisioning can also use a runtime account from a host-provided binding.
    const bindingPath = join(root, "resource-config.json");
    await writeFile(bindingPath, JSON.stringify({ format: "mao.business-resource-config/1", bindings: {
      [systemId]: { retained: { adapter: "postgresql", runtime: { dsnEnv: "MAO_TEST_PREBOUND_RUNTIME" } } },
    } }));
    const prebound = new MachinePostgres({ root, store, env: { ...env, MAO_BUSINESS_RESOURCE_CONFIG: bindingPath, MAO_TEST_PREBOUND_RUNTIME: targetUrl.href } });
    const newGrant = { mode: "binding", resourceId: "retained" } as const;
    const retained = await prebound.connect(scope, newGrant);
    await prebound.retain(scope.machineId, newGrant);
    expect(await probe(connection.tcpForward.hostPort)).toBe("closed");
    await connection.close();
    const retainedSql = new Bun.SQL(relayUrl(retained).href, { max: 1 });
    try { expect(await retainedSql.unsafe("SELECT count(*)::int AS n FROM orders")).toEqual([{ n: 3 }]); }
    finally { await retainedSql.close(); }
    await prebound.revoke(scope.machineId);
    expect(await probe(retained.tcpForward.hostPort)).toBe("closed");
    await retained.close();
  } finally {
    await service.revoke(scope.machineId);
    for (const url of provisioned) {
      // These identifiers are generated by this test's per-run provisioning key.
      const name = url.pathname.slice(1);
      if (/^mao_mdb_[0-9a-f]{36}$/.test(name) && /^mao_musr_[0-9a-f]{36}$/.test(url.username)) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.unsafe(`DROP ROLE IF EXISTS ${url.username}`);
      }
    }
    await admin.close();
    await store.close();
    await storage.state.close();
    await Promise.all([root, targetRoot].map((dir) => rm(dir, { recursive: true, force: true })));
  }
});
