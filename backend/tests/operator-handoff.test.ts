import { expect, test } from "bun:test";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { OperatorCoordinator } from "../src/operator";
import { EventBus } from "../src/event-bus";
import { operatorSignalForTurn } from "../src/operator-signal";
import { request } from "../src/legacy/factoryctl";
import type { OfficialSpawn } from "../src/harness";

function output(...lines: unknown[]) {
  return { stdout: new ReadableStream<Uint8Array>({ start(c) {
    c.enqueue(new TextEncoder().encode(lines.map(line => JSON.stringify(line)).join("\n") + "\n"));
    c.close();
  } }), kill() {} };
}

const question = { type: "mao.operator_signal", kind: "question", summary: "Which currency?",
  options: [{ value: "USD", label: "Dollar" }, { value: "EUR", label: "Euro" }], allow_custom: false };
const done = { type: "result", result: "done" };
const image = "registry.example/fixture@sha256:" + "a".repeat(64);

async function fixture(mode: "sync" | "async", spawn: OfficialSpawn) {
  const sync = mode === "sync" ? new SqliteStore(":memory:", ":memory:") : undefined;
  const asyncStore = sync ? undefined : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(
    new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const store = sync ?? asyncStore!;
  const events = sync && new EventBus(sync);
  const operator = sync
    ? new OperatorCoordinator({ store: sync, events: events!, spawn })
    : new AsyncOperatorCoordinator({ store: asyncStore!, spawn });
  const system = await store.createBusinessSystem({ name: "Finance" });
  const project = sync ? sync.createIntake({ business_system_id: system.id, name: "Billing" })
    : await asyncStore!.createProject({ businessSystemId: system.id, name: "Billing" });
  const unit = sync ? sync.getBusinessUnit(project.id + ":operator")! : await asyncStore!.createBusinessUnit({
    id: "op", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Billing", status: "ready", metadata: {},
  });
  await store.saveHarnessProfile({ runtime: "codex", role: "operator", model: "fixture", baseUrl: "", mode: "session", image });
  const run = sync ? sync.createBusinessRun(system.id)! : await asyncStore!.createBusinessRun({ businessSystemId: system.id });
  const id = (await store.listUnitRuns(run.id)).find(row => row.unitId === unit.id)!.id;
  const row = () => store.getUnitRun(run.id, id);
  const dispatch = () => operator.dispatch(run.id, id);
  const actions = () => store.db.query<{ status: string; foreman_inbox_id: string; source_id: string; payload: string }>(
    "SELECT status,foreman_inbox_id,source_id,payload FROM action_requests WHERE unit_run_id=?").all(id);
  return { sync, asyncStore, events, store, system, project, run, unit, id, dispatch, actions, row, close: async () => {
    await operator.close();
    await store.close();
  } };
}

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Operator turns notifications into durable waits even without severity`, async () => {
    const first = { ...question, requires_action: false, requestId: "currency" };
    const f = await fixture(mode, () => output(first, first, { ...question, summary: "Another question", requires_action: false },
      { ...question, requestId: "currency", requiresAction: true }, done));
    try {
      await f.dispatch();
      expect(await f.row()).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
      const actions = await f.actions();
      expect(actions).toHaveLength(1);
      const [action] = actions;
      expect(action.status).toBe("open");
      expect(JSON.parse(action.payload).question).toEqual({ attempt: 1, options: question.options, allowCustomInput: false });
      expect(await f.store.getForemanMessage(action.foreman_inbox_id)).toMatchObject({ status: "queued" });
      const linked = await f.store.db.query("SELECT waiting_foreman_id FROM unit_runs WHERE id=?").get(f.id);
      expect(linked).toMatchObject({ waiting_foreman_id: action.foreman_inbox_id });
      const signals = await f.store.listOperatorSignals(f.system.id);
      expect(signals).toHaveLength(3);
      expect(signals.filter(s => s.requiresAction)).toMatchObject([{ severity: "blocking" }]);
    } finally { await f.close(); }
  });

  test(`${mode} invalid official Operator requests cannot finish successfully`, async () => {
    const f = await fixture(mode, () => output({ ...question, severity: "info", requiresAction: true }, done));
    try {
      await f.dispatch();
      expect((await f.row())?.status).toBe("failed");
      expect((await f.row())?.error).toContain("OPERATOR_SIGNAL_INVALID: severity/requires_action");
    } finally { await f.close(); }
  });

  test(`${mode} mailbox rejects invalid signals and accepts a corrected question`, async () => {
    const replies: unknown[] = [];
    const f = await fixture(mode, async (_argv, opts) => {
      for (const data of [{ kind: "unknown", summary: "invalid" }, { summary: "" }, question]) {
        replies.push(await request("operator.signal", data, { ctl: opts.operatorMailbox!, timeoutMs: 3000, pollIntervalMs: 10 }));
      }
      return output(done);
    });
    try {
      await f.dispatch();
      expect(replies).toMatchObject([
        { ok: false, error: { code: "OPERATOR_SIGNAL_INVALID" } },
        { ok: false, error: { code: "OPERATOR_SIGNAL_INVALID" } },
        { ok: true, result: { accepted: true } },
      ]);
      expect((await f.row())?.status).toBe("waiting_resources");
      expect(await f.actions()).toHaveLength(1);
    } finally { await f.close(); }
  });
}

test("signal normalization separates attempts, notifications, resources and question rounds", async () => {
  const f = await fixture("sync", () => output(done));
  try {
    const run = (await f.row())!;
    const parse = (data: Record<string, unknown>) => operatorSignalForTurn(f.unit, run, "script", data);
    expect(parse({ kind: "completed", summary: "done" })).toMatchObject({ requiresAction: false, severity: "info" });
    expect(parse({ metadata: question })).toMatchObject({ requiresAction: true, severity: "blocking" });
    for (const data of [{ ...question, requires_action: true, requiresAction: false },
      { ...question, kind: "invalid" }, { ...question, summary: "" }, { ...question, options: ["USD", "USD"] }]) {
      expect(() => parse(data)).toThrow("OPERATOR_SIGNAL_INVALID");
    }
    const variants = [
      parse(question), parse({ ...question, detail: "Invoice 2" }), parse({ ...question, required_resource: "USD" }),
      parse({ ...question, refs: ["invoice"] }), parse({ ...question, requires_action: false }),
      operatorSignalForTurn(f.unit, { ...run, attempt: 2 }, "script", question),
      operatorSignalForTurn(f.unit, run, "script", question, 1),
    ];
    expect(new Set(variants.map(x => x.dedupeKey)).size).toBe(variants.length);
  } finally { await f.close(); }
});
