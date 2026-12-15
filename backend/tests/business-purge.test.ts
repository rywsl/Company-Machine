import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { purgeAsyncBusinessRows, purgeBusinessRows } from "../src/business-purge";
import { SqliteStore } from "../src/db";
import { foremanPlanScope } from "../src/foreman-plans";
import { createMaterialFileStage } from "../src/material-files";
import { OperatorSkills } from "../src/operator-skills";
import { LocalBlobProvider } from "../src/providers";
import { createApp } from "../src/server";
import { assertIdentifier } from "../src/sql";
import { AsyncProviderStateDatabase, type AsyncStateDatabase, type StateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { VaultStore } from "../src/vault";

const expired = "past' OR 1=1 --";
const kept = "kept";
const at = "2026-01-01T00:00:00.000Z";
const sharedDigest = "shared";

function fixture(id: string): Array<[string, ...string[]]> {
  const project = id + ":project";
  const unit = id + ":machine";
  const run = id + ":run";
  const unitRun = id + ":unit-run";
  const artifact = id + ":artifact";
  const message = id + ":message";
  return [
    ["INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES (?,?,'active',?,?)", id, id, at, at],
    ["INSERT INTO projects(id,business_system_id,name,created_at,updated_at) VALUES (?,?,?,?,?)", project, id, project, at, at],
    ["INSERT INTO project_sources(id,project_id,kind,local_folder,created_at) VALUES (?,?,'local_folder',?,?)", id + ":source", project, "D:\\fixture", at],
    ["INSERT INTO business_units(id,business_system_id,project_id,kind,name,status,created_at,updated_at) VALUES (?,?,?,'machine',?,'ready',?,?)", unit, id, project, unit, at, at],
    ["INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,'completed','manual',?,?)", run, id, at, at],
    ["INSERT INTO unit_runs(id,run_id,unit_id,status,created_at,updated_at) VALUES (?,?,?,'completed',?,?)", unitRun, run, unit, at, at],
    ["INSERT INTO artifacts(id,project_id,kind,ref,created_at) VALUES (?,?,'file',?,?)", artifact, project, "cas://" + sharedDigest, at],
    ["INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,0,?,1)", artifact, sharedDigest],
    ["INSERT INTO business_run_upstream_inputs(run_id,artifact_id,ref) VALUES (?,?,?)", run, expired + ":artifact", "cas://" + sharedDigest],
    ["INSERT INTO secret_requests(id,project_id,name,vault_ref,status,created_at,updated_at) VALUES (?,?,'KEY','vault://shared/key','available',?,?)", id + ":secret", project, at, at],
    ["INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,'user','test',?,?)", message, JSON.stringify({ project_id: project }), at],
    ["INSERT INTO foreman_outbox(id,message_id,text,status,created_at,queue_seq) VALUES (?,?,'test','done',?,1)", id + ":inbox", message, at],
    ["INSERT INTO foreman_plans(id,scope_key,version,body,entries,status) VALUES (?,?,1,'test','[]','accepted')", id + ":plan", foremanPlanScope({ business_system_id: id, project_id: project })],
    ["INSERT INTO machine_development(machine_id,business_system_id,revision,state) VALUES (?,?,1,'{}')", unit, id],
    ["INSERT INTO runtime_revisions(id,business_system_id,target_kind,target_id,patch_summary,created_by,status,created_at) VALUES (?,?,'machine',?,'fixture','test','active',?)", id + ":revision", id, unit, at],
    ["INSERT INTO runtime_control_requests(id,business_system_id,target_kind,target_id,revision_id,kind,scope,reason,status,created_by,created_at) VALUES (?,?,'machine',?,?,'apply','{}','fixture','applied','test',?)", id + ":control", id, unit, id + ":revision", at],
    ["INSERT INTO improvement_requests(id,business_system_id,project_id,feedback,status,created_by,created_at,updated_at) VALUES (?,?,?,'fixture','completed','test',?,?)", id + ":improvement", id, project, at, at],
    ["INSERT INTO delivery_webhooks(id,business_system_id,project_id,target_url,event_types,secret_ref,auth_kind,created_at,updated_at) VALUES (?,?,?,'https://example.test','[]','vault://shared/key','none',?,?)", id + ":webhook", id, project, at, at],
    ["INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,created_at,updated_at) VALUES (?,?,?,'project.intake','{}','delivered',?,?)", id + ":delivery", id + ":webhook", id + ":event", at, at],
    ["INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,'project.intake','{}',?)", id === expired ? "1" : "2", id + ":event", at],
  ];
}

const sharedFixtures: Array<[string, ...string[]]> = [
  ["INSERT INTO factory_links(source_system_id,target_system_id) VALUES (?,?)", expired, kept],
  ["INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES ('global','user','test','{}',?)", at],
  ["INSERT INTO foreman_plans(id,scope_key,version,body,entries,status) VALUES ('global',?,1,'test','[]','accepted')", foremanPlanScope({})],
];

const tables = [
  "business_systems", "projects", "project_sources", "business_units", "business_runs", "unit_runs",
  "artifacts", "artifact_file_grants", "business_run_upstream_inputs", "secret_requests", "foreman_outbox",
  "machine_development", "runtime_revisions", "runtime_control_requests", "improvement_requests",
  "delivery_webhooks", "deliveries",
] as const;

test("synchronous permanent deletion uses the Web server schema and removes only owned rows", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-purge-"));
  const vault = new VaultStore(join(root, "vault.json"), join(root, "vault.key"));
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false, vault });
  const db = app.store.db;
  try {
    db.exec("PRAGMA foreign_keys=ON");
    for (const [sql, ...params] of [...fixture(expired), ...fixture(kept), ...sharedFixtures]) db.query(sql).run(...params);
    for (const id of [expired, kept]) {
      const unitRun = id + ":unit-run";
      db.query("INSERT INTO machine_attempts(unit_run_id,attempt,session_id,status,started_at) VALUES (?,1,'session','completed',?)").run(unitRun, at);
      db.query("INSERT INTO unit_run_owners(unit_run_id,token,pid) VALUES (?,'test',1)").run(unitRun);
    }
    db.transaction(() => purgeBusinessRows(db, expired)).immediate();
    for (const table of [...tables, "machine_attempts", "unit_run_owners"]) {
      expect(db.query(`SELECT * FROM ${assertIdentifier(table, "table")}`).all()).toHaveLength(1);
    }
    expect(db.query("SELECT id FROM business_systems").all()).toEqual([{ id: kept }]);
    expect(db.query("SELECT id FROM foreman_plans ORDER BY id").all()).toEqual([{ id: "global" }, { id: kept + ":plan" }]);
    expect(db.query("SELECT id FROM business_talk_messages ORDER BY id").all()).toEqual([{ id: "global" }, { id: kept + ":message" }]);
    expect(db.query("SELECT * FROM factory_links").all()).toEqual([]);
    expect(db.query("SELECT * FROM business_events").all()).toHaveLength(2);
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asynchronous permanent deletion handles non-cascading grants and retains the surviving run's upstream input", async () => {
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(db);
  try {
    for (const [sql, ...params] of [...fixture(expired), ...fixture(kept), ...sharedFixtures]) await db.query(sql).run(...params);
    for (const id of [expired, kept]) {
      await db.query("INSERT INTO async_unit_execution(unit_run_id,binding) VALUES (?,'{}')").run(id + ":unit-run");
      await db.query("INSERT INTO foreman_mailbox_receipts(message_id,request_id,digest,reply) VALUES (?,'request','shared','{}')").run(id + ":inbox");
    }
    await db.transaction((transaction) => purgeAsyncBusinessRows(transaction, expired));
    for (const table of [...tables, "async_unit_execution", "foreman_mailbox_receipts"]) {
      expect(await db.query(`SELECT * FROM ${assertIdentifier(table, "table")}`).all()).toHaveLength(1);
    }
    expect(await db.query("SELECT id FROM business_systems").all()).toEqual([{ id: kept }]);
    expect(await db.query("SELECT run_id,artifact_id FROM business_run_upstream_inputs").all()).toEqual([{ run_id: kept + ":run", artifact_id: expired + ":artifact" }]);
    expect(await db.query("SELECT digest FROM artifact_file_grants").all()).toEqual([{ digest: sharedDigest }]);
    expect(await db.query("SELECT * FROM factory_links").all()).toEqual([]);
    expect(await db.query("SELECT * FROM business_events").all()).toHaveLength(2);
  } finally {
    await store.close();
  }
});

async function verifyRetainedUpstreamInput(
  store: SqliteStore | AsyncBusinessStore,
  blob: LocalBlobProvider,
  purge: (id: string) => void | Promise<void>,
) {
  const { db } = store;
  const source = "input-source";
  const first = "input-first-receiver";
  const last = "input-last-receiver";
  const artifactId = source + ":artifact";
  const ref = "artifact://" + artifactId;
  const bytes = new TextEncoder().encode("Existing run input");
  const digest = await blob.put(bytes);
  const record = { title: "Selected input", lineage: ["material://original"], files: [{ path: "selected.txt", ref: "cas://" + digest }] };
  for (const id of [source, first, last]) {
    await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES (?,?,'active',?,?)").run(id, id, at, at);
    await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,'completed','manual',?,?)")
      .run(id + ":run", id, at, at);
  }
  await db.query("INSERT INTO projects(id,business_system_id,name,created_at,updated_at) VALUES (?,?,?,?,?)").run(source + ":project", source, source, at, at);
  const addArtifact = db.query("INSERT INTO artifacts(id,project_id,kind,ref,metadata,created_at) VALUES (?,?,'file',?,?,?)");
  await addArtifact.run(artifactId, source + ":project", "cas://" + digest, JSON.stringify(record), at);
  await addArtifact.run(source + ":private-artifact", source + ":project", "private://record", "{}", at);
  await db.query("INSERT INTO artifact_file_grants(artifact_id,position,digest,size) VALUES (?,0,?,?)").run(artifactId, digest, bytes.length);
  await db.query("INSERT INTO factory_links(source_system_id,target_system_id) VALUES (?,?)").run(source, first);
  for (const id of [first, last]) {
    await db.query("INSERT INTO business_run_upstream_inputs(run_id,artifact_id,ref) VALUES (?,?,?)").run(id + ":run", artifactId, ref);
  }
  const resolved = { ref, upstream: true, record: { ...record, id: artifactId, projectId: source + ":project" },
    upstreamFiles: [{ artifactId, position: 0, digest, size: bytes.length }] };
  const read = (id: string, runId = id + ":run", selected = ref) => store.resolveBusinessRunMaterialRefs(id, runId, [selected]);
  expect(await read(first)).toMatchObject([resolved]);
  expect((await store.factoryRunInputCandidates(first, () => true)).map(item => item.ref)).toContain(ref);

  await db.query(`INSERT INTO business_recycle_bin(business_system_id,previous_status,deletion_scope,project_count,deleted_at,expires_at)
    VALUES (?,'active','unit_and_projects',1,?,?)`).run(source, at, "2026-01-02T00:00:00.000Z");
  await db.query("UPDATE business_systems SET status='archived' WHERE id=?").run(source);
  expect(await store.factoryRunInputCandidates(first, () => true)).toEqual([]);
  expect(await store.listBusinessSystemArtifacts(source)).toEqual([]);
  expect(await read(first)).toMatchObject([resolved]);

  await purge(source);
  expect(await db.query("SELECT id FROM artifacts").all()).toEqual([]);
  expect(await db.query("SELECT digest FROM artifact_file_grants").all()).toEqual([]);
  expect(await db.query("SELECT id FROM business_upstream_artifact_snapshots").all()).toEqual([{ id: artifactId }]);
  expect(await store.factoryRunInputCandidates(first, () => true)).toEqual([]);
  expect(await store.listBusinessSystemArtifacts(source)).toEqual([]);
  const [retained] = await read(first);
  expect(retained).toMatchObject(resolved);
  const stage = createMaterialFileStage(blob);
  try {
    const prepared = await stage.prepareInputs(retained.upstreamFiles ?? [], { native: true });
    expect(prepared.files).toHaveLength(1);
    expect(await Bun.file(prepared.files[0].localPath!).text()).toBe("Existing run input");
  } finally {
    stage.close();
  }
  expect(await read(first, "different-run")).toEqual([{ ref, record: undefined }]);
  expect(await read(source, first + ":run")).toEqual([{ ref, record: undefined }]);
  const alias = "material://" + artifactId;
  expect(await read(first, first + ":run", alias)).toEqual([{ ref: alias, record: undefined }]);

  await purge(first);
  expect(await read(first)).toEqual([{ ref, record: undefined }]);
  expect(await read(last)).toMatchObject([resolved]);
  await purge(last);
  expect(await db.query("SELECT id FROM business_upstream_artifact_snapshots").all()).toEqual([]);
  expect(await db.query("SELECT digest FROM business_upstream_artifact_files").all()).toEqual([]);
  expect(await blob.exists(digest)).toBe(true);
}

test("synchronous run inputs remain available through upstream deletion and are collected after the last consumer", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-purge-inputs-"));
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    await verifyRetainedUpstreamInput(store, new LocalBlobProvider(root),
      id => store.db.transaction(() => purgeBusinessRows(store.db, id)).immediate());
  } finally {
    store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asynchronous run inputs remain available through upstream deletion and are collected after the last consumer", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-purge-inputs-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(db);
  try {
    await verifyRetainedUpstreamInput(store, new LocalBlobProvider(root), id => db.transaction(transaction => purgeAsyncBusinessRows(transaction, id)));
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function verifyPublishedSkills(
  db: StateDatabase | AsyncStateDatabase,
  blob: LocalBlobProvider,
  purge: (id: string) => void | Promise<void>,
) {
  const source = "source";
  const first = "first-receiver";
  const last = "last-receiver";
  const bodies = new TextEncoder().encode("Fixture skill");
  const digest = await blob.put(bodies);
  const document = { summary: "Fixture", applicability: "Testing", files: [{ path: "SKILL.md", digest, size: bodies.length }] };
  const addVersion = (id: string, owner: string, key: string) => db.query(`INSERT INTO operator_skill_versions
    (id,business_system_id,unit_id,skill_key,document,base_generation,executable,source_run_id,source_unit_run_id,source_attempt,created_at)
    VALUES (?,?,?,?,?,0,0,?,?,1,?)`).run(id, owner, owner + ":operator", key, JSON.stringify(document), owner + ":run", owner + ":unit-run", at);
  for (const owner of [source, first, last]) {
    await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES (?,?,'active',?,?)").run(owner, owner, at, at);
    await db.query("INSERT INTO business_units(id,business_system_id,kind,name,status,created_at,updated_at) VALUES (?,?,'operator',?,'ready',?,?)")
      .run(owner + ":operator", owner, owner, at, at);
  }
  await addVersion("shared-version", source, "shared");
  await addVersion("private-version", source, "private");
  await addVersion("live-source-version", first, "owned");
  const publish = db.query("INSERT INTO operator_skill_publications(version_id,business_system_id,published_at) VALUES (?,?,?)");
  await publish.run("shared-version", first, at);
  await publish.run("shared-version", last, at);
  await publish.run("live-source-version", source, at);
  const versionById = (id: string) => db.query("SELECT id FROM operator_skill_versions WHERE id=?").get(id);

  await purge(source);
  expect(await db.query("SELECT id FROM business_systems WHERE id=?").get(source)).toBeNull();
  expect(await versionById("private-version")).toBeNull();
  expect(await versionById("live-source-version")).toEqual({ id: "live-source-version" });
  expect(await db.query("SELECT business_system_id FROM operator_skill_publications WHERE version_id=? ORDER BY business_system_id").all("shared-version"))
    .toEqual([{ business_system_id: first }, { business_system_id: last }]);
  const skills = new OperatorSkills(db, blob, () => at);
  const scope = { businessSystemId: last, unitId: last + ":operator", runId: last + ":run", unitRunId: last + ":unit-run", attempt: 1 };
  const verifyOwnership = async () => {};
  expect(await skills.mailbox(scope, "operator.skill.catalog", {}, verifyOwnership, value => value))
    .toMatchObject([{ id: "shared-version", sourceSystemId: source }]);
  expect(await skills.mailbox(scope, "operator.skill.adopt", { versionId: "shared-version", key: "adopted" }, verifyOwnership, value => value))
    .toMatchObject({ key: "adopted", saved: true });
  expect(await db.query("SELECT business_system_id,skill_key FROM operator_skill_versions WHERE business_system_id=?").get(last))
    .toEqual({ business_system_id: last, skill_key: "adopted" });

  await purge(first);
  expect(await versionById("shared-version")).toEqual({ id: "shared-version" });
  expect(await versionById("live-source-version")).toBeNull();
  await purge(last);
  expect(await db.query("SELECT * FROM operator_skill_publications").all()).toEqual([]);
  expect(await db.query("SELECT * FROM operator_skill_versions").all()).toEqual([]);
  expect(await blob.exists(digest)).toBe(true);
}

test("synchronous purge retains published skill versions through the last receiving unit", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-purge-skills-"));
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    await verifyPublishedSkills(store.db, new LocalBlobProvider(root), id => store.db.transaction(() => purgeBusinessRows(store.db, id)).immediate());
  } finally {
    store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asynchronous purge retains published skill versions through the last receiving unit", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-purge-skills-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(db);
  try {
    await verifyPublishedSkills(db, new LocalBlobProvider(root), id => db.transaction(transaction => purgeAsyncBusinessRows(transaction, id)));
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
