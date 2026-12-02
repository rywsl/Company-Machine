import { expect, test } from "bun:test";
import { AsyncBusinessStore } from "../src/async-db";
import { SqliteStore } from "../src/db";
import { foremanActionContext } from "../src/foreman-action-context";
import { AsyncProviderStateDatabase, type AsyncStateDatabase, type StateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const current = "2026-01-02T00:00:00.000Z";

async function seedWaits(database: StateDatabase | AsyncStateDatabase) {
  const fixtures = [
    { runId: "run-1", unitId: "machine-1", unitRunId: "attempt-1", systemId: "system-1", projectId: "project-1" },
    { runId: "run-2", unitId: "machine-2", unitRunId: "attempt-2", systemId: "system-1", projectId: "project-2" },
    { runId: "run-3", unitId: "machine-3", unitRunId: "attempt-3", systemId: "system-2", projectId: "project-3" },
  ];
  for (const { runId, unitId, unitRunId, systemId, projectId } of fixtures) {
    await database.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,'running','test',?,?)").run(runId, systemId, current, current);
    await database.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,status,created_at,updated_at) VALUES (?,?,?,'machine',?,'ready',?,?)").run(unitId, systemId, projectId, unitId, current, current);
    await database.query("INSERT INTO unit_runs(id,run_id,unit_id,status,error,created_at,updated_at) VALUES (?,?,?,'waiting_resources','waiting-foreman-action',?,?)").run(unitRunId, runId, unitId, current, current);
  }
  await database.query("INSERT INTO foreman_outbox(id,message_id,text,status,business_reason,created_at,queue_seq) VALUES ('inbox-1','message-1','internal body','failed','SESSION_TIMEOUT',?,1)").run(current);
  await database.query(`INSERT INTO operator_foreman_signals
    (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,detail,required_resource,requested_action,source,requires_action,dedupe_key,status,foreman_inbox_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'resource_request','blocking','Prepare project source',?,'project-source','Validate checkout','platform',1,?,'acknowledged','inbox-1',?,?)`)
    .run("signal-1", "run-1", "attempt-1", "machine-1", "system-1", "project-1", "repo token=fixture-private", "signal-1", current, current);
  await database.query(`INSERT INTO action_requests
    (id,source,source_id,run_id,unit_run_id,foreman_inbox_id,kind,summary,payload,status,created_at,updated_at)
    VALUES ('action-1','operator_signal','signal-1','run-1','attempt-1','inbox-1','resource_request','Prepare project source',?,'failed',?,?)`)
    .run(JSON.stringify({ secret: "payload-private" }), current, current);
  await database.query("INSERT INTO action_receipts(id,action_id,outcome,reason,created_at) VALUES ('receipt-1','action-1','failed','SESSION_TIMEOUT',?)").run(current);
  // A historical paused UnitRun can have a signal from before the action was persisted.
  await database.query(`INSERT INTO operator_foreman_signals
    (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,required_resource,permission_request,source,requires_action,dedupe_key,status,created_at,updated_at)
    VALUES ('signal-2','run-2','attempt-2','machine-2','system-1','project-2','permission_request','blocking','Model endpoint unreachable','sandbox-network',?,'platform',1,'signal-2','queued',?,?)`)
    .run(JSON.stringify({ network: "bridge" }), current, current);
  await database.query("UPDATE unit_runs SET waiting_foreman_id='current-inbox' WHERE id='attempt-3'").run();
  for (const [id, inboxId, updatedAt] of [["old-action", "old-inbox", "2026-01-03T00:00:00.000Z"], ["current-action", "current-inbox", current]]) {
    await database.query(`INSERT INTO action_requests
      (id,source,source_id,run_id,unit_run_id,foreman_inbox_id,kind,summary,status,created_at,updated_at)
      VALUES (?,'operator_signal',?,'run-3','attempt-3',?,'resource_request','Prepare project source','open',?,?)`)
      .run(id, id, inboxId, current, updatedAt);
  }
}

async function verifyWaits(read: (scope: Parameters<typeof foremanActionContext>[1]) => unknown) {
  const scope = { systemId: "system-1", metadata: { references: [{ kind: "unit_run", id: "attempt-1" }, { kind: "run", id: "run-3" }] } };
  const waits = await read(scope);
  expect(waits).toMatchObject([{
    runId: "run-1", unitRunId: "attempt-1", unitId: "machine-1", unitKind: "machine", code: "waiting-foreman-action",
    actions: [{ id: "action-1", resource: "project-source", detail: "repo token=[REDACTED]", foremanInboxId: "inbox-1", foremanStatus: "failed", receipt: { outcome: "failed", reason: "SESSION_TIMEOUT" } }],
  }]);
  expect(JSON.stringify(waits)).not.toMatch(/fixture-private|payload-private|internal body/);
  expect(await read({ ...scope, projectId: "project-2" })).toEqual([]);
  expect(await read({ systemId: "system-1", runId: "run-1", unitRunIds: [] })).toEqual([]);
  expect(await read({ systemId: "system-1", projectId: "project-2", metadata: { references: [{ kind: "machine", id: "machine-2" }] } })).toMatchObject([
    { unitRunId: "attempt-2", actions: [{ signalId: "signal-2", resource: "sandbox-network", permissionRequest: { network: "bridge" } }] },
  ]);
  expect(await read({ systemId: "system-2", runId: "run-3" })).toMatchObject([
    { unitRunId: "attempt-3", actions: [{ id: "current-action", foremanInboxId: "current-inbox" }] },
  ]);
}

test("looks up scoped Foreman waits and receipts in the SQLite control plane", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    await seedWaits(store.db);
    await verifyWaits((scope) => foremanActionContext(store.db, scope));
  } finally { store.close(); }
});

test("looks up scoped Foreman waits and receipts through the async state provider", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
  try {
    await seedWaits(store.db);
    await verifyWaits((scope) => foremanActionContext(store.db, scope));
  } finally { await store.close(); }
});
