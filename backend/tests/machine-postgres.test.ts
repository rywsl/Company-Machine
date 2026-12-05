import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { AsyncBusinessStore } from "../src/async-db";
import { acceptAsyncBusinessSystem } from "../src/async-portability";
import { importBusinessBundleFile, writeBusinessBundleDirectory, writeBusinessBundleFile } from "../src/business-bundle";
import { captureExternalResources, restoreExternalResources, withExternalArchiveCut } from "../src/external-archive";
import { inlineResourceConnection } from "../src/external-resource-types";
import { MachineDevelopment, type MachineDevelopmentRecord } from "../src/machine-development";
import { machinePostgresDeclarations, MachinePostgres, managedMachinePostgresSettings } from "../src/machine-postgres";
import { openMachinePostgresRelay } from "../src/machine-postgres-relay";
import { createAsyncStorageProviders } from "../src/storage-factory";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";

const integrationDsn = process.env.MAO_TEST_MACHINE_POSTGRES_DSN;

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
  const install = async (from: typeof source, to: typeof target, id: string, installationId: string) => {
    const folder = join(root, installationId);
    const zip = join(root, installationId + ".zip");
    const manifest = await writeBusinessBundleDirectory(from, [{ id }], folder, { includeSensitive: ["*"] });
    await writeBusinessBundleFile(zip, folder, manifest);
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
    } finally { await sourceSql.close(); }
    const importedId = await install(source, target, system.id, "orders-import");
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
    const thirdId = await install(target, third, importedId, "orders-second-import");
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
    await sql.close();
    const document: Record<string, unknown> = { system: { id: systemId } };
    await withExternalArchiveCut(systemId, { root, env }, async () => {
      await expect(service.connect(scope, grant)).rejects.toHaveProperty("code", "MACHINE_POSTGRES_UNAVAILABLE");
      await captureExternalResources(document, { root, env, ...storage, store, includeSensitive: true });
    });
    expect((document.externalResources as Array<{ status: string }>)[0].status).toBe("included");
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
      expect(await restoredSql.unsafe("SELECT * FROM orders ORDER BY id")).toEqual([{ id: 1, label: "first" }]);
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
    try { expect(await retainedSql.unsafe("SELECT count(*)::int AS n FROM orders")).toEqual([{ n: 2 }]); }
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
