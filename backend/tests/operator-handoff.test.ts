import { expect, test } from "bun:test";
import { resourceTurnReply } from "../src/foreman-resource-reply";
import { locales } from "../../shared/locales";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";
import { operatorLoginTicket } from "../src/operator-browser-login";
import { RuntimeRevisionStore } from "../src/runtime-revisions";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { ForemanCoordinator } from "../src/foreman";
import { AsyncForemanCoordinator, AsyncOperatorCoordinator } from "../src/async-coordinators";
import { OperatorCoordinator } from "../src/operator";
import { EventBus } from "../src/event-bus";
import { questionCardInput } from "../src/operator-question";
import { operatorSignalForTurn } from "../src/operator-signal";
import { businessResourceRoutes, completeBrowserResource, getPendingBusinessResourceSignal } from "../src/business-resource-grants";
import { request } from "../src/legacy/factoryctl";
import { foremanMailboxRunVerification } from "../src/foreman-mailbox";
import type { OfficialSpawn } from "../src/harness";
import type { OperatorBindingFailure } from "../src/operator-binding";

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

async function foremanFixture(f: Awaited<ReturnType<typeof fixture>>, spawn: OfficialSpawn, wakes: string[] = [],
  fetchBusiness: (request:Request)=>Promise<Response> = async () => new Response("{}")) {
  await f.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
  return f.sync
    ? new ForemanCoordinator({ store: f.sync, events: f.events!, spawn, fetchBusiness, resumeOperator: (runId) => { wakes.push(runId); } })
    : new AsyncForemanCoordinator({ store: f.asyncStore!, spawn, foremanFetch: fetchBusiness }, async runId => { wakes.push(runId); });
}

test("an accepted fault retry releases the Foreman scope before the Operator finishes", {timeout:15000}, async () => {
  for (const mode of ["sync","async"] as const) {
    const f = await fixture(mode,()=>output(done));
    const mismatch: OperatorBindingFailure = {reason:"operator-harness-mismatch",requiredRuntime:"codex",configuredRuntimes:["kimi-code"]};
    if (f.sync) f.sync.blockOperatorBinding((await f.row())!,f.unit,mismatch);
    else await f.asyncStore!.completeUnitRun(f.id,"waiting_resources",[],mismatch,undefined,[],1);
    const [action] = await f.actions();
    let closed = 0;
    const calls:string[] = [];
    const foreman = await foremanFixture(f, (_argv,opts) => {
      const retry = async (attempt:number) => request("business.run.retry",
        {systemId:f.system.id,runId:f.run.id,unitRunId:f.id,attempt},
        {ctl:opts.foremanMailbox!,timeoutMs:2500,pollIntervalMs:5});
      // Keep stdout open as a model would while polling. The failed retry must not close this session.
      const stdout = new ReadableStream<Uint8Array>({start(controller) {
        void retry(99).then(()=>retry(1)).catch(()=>{});
        controller.enqueue(new TextEncoder().encode('{"type":"thread.started","thread_id":"repair"}\n'));
      }});
      return {stdout,kill(){ closed++; }};
    },[],async req=>{
      const source=foremanMailboxRunVerification(req)!;
      calls.push(new URL(req.url).pathname);
      const run=await f.store.retryUnitFault(f.system.id,source);
      return run ? Response.json({id:run.id,status:run.status},{status:202}) : Response.json({code:"FAULT_VERIFICATION_UNAVAILABLE"},{status:409});
    });
    try {
      await foreman.dispatch(action.foreman_inbox_id);
      expect(calls).toHaveLength(2);
      expect(closed).toBeGreaterThan(0);
      expect(await f.row()).toMatchObject({attempt:2,status:"queued"});
      expect(await f.store.getForemanMessage(action.foreman_inbox_id)).toMatchObject({status:"done",businessStatus:"verification_pending"});
      expect(await f.store.listHumanActionCards()).toHaveLength(0);
    } finally {await foreman.close(); await f.close();}
  }
});

test("login mailbox commits one scoped card without Foreman and fences late confirmations", async () => {
  for (const mode of ["sync", "async"] as const) {
    const args = { name: "SITE_USER", entry: "https://service.example/login", purpose: "读取搜索结果" };
    const replies: unknown[] = [];
    const f = await fixture(mode, async (_, opts) => {
      for (const extra of [{ accountId: "other" }, { entry: "http://127.0.0.1/" }, { entry: args.entry + "?token=example" }, {}]) {
        replies.push(await request("browser.authorization.request", { ...args, ...extra },
          { ctl: opts.operatorMailbox!, timeoutMs: 3000, pollIntervalMs: 5 }));
      }
      return output(done);
    });
    try {
      await f.dispatch();
      expect(replies).toMatchObject([{ok:false},{ok:false},{ok:false},{ok:true,result:{accepted:true}}]);
      const [action] = await f.actions();
      expect(action.status).toBe("waiting_human");
      expect(await f.store.getForemanMessage(action.foreman_inbox_id)).toMatchObject({status:"done",businessStatus:"blocked_input"});
      expect(await f.row()).toMatchObject({status:"waiting_resources",attempt:1});
      expect(await getPendingBusinessResourceSignal(f.store.db,action.source_id)).toMatchObject({
        operatorLogin:true,names:[args.name],unit_id:f.unit.id,project_id:f.project.id,
      });
      await f.dispatch();
      const cards = (await f.store.listHumanActionCards()).filter(c=>c.kind==="browser_authorization");
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({status:"open",projectId:f.project.id,sourceRef:action.source_id,summary:"https://service.example"});
      const authorization = {signalId:action.source_id,name:args.name,accountId:String(cards[0].payload.accountId)};
      expect(await completeBrowserResource(f.store,authorization)).toEqual([]);
      expect((await f.row())?.status).toBe("waiting_resources");
      await f.store.db.query("UPDATE browser_authorizations SET status='finishing' WHERE id=?").run(action.source_id);
      const late = completeBrowserResource(f.store,authorization);
      await f.store.cancelBusinessRun(f.run.id);
      expect(await late).toEqual([]);
      expect(await f.store.db.query("SELECT status FROM human_action_cards WHERE id=?").get(cards[0].id)).toEqual({status:"cancelled"});
      await f.store.retryBusinessRun(f.run.id);
      expect(await completeBrowserResource(f.store,authorization)).toEqual([]);
      expect(await f.row()).toMatchObject({status:"queued",attempt:2});
      expect(await f.store.db.query("SELECT * FROM business_resource_grants").all()).toHaveLength(0);
    } finally { await f.close(); }
  }
});

async function ordinaryWait(mode: "sync" | "async", name: string) {
  const f = await fixture(mode, () => output({ type: question.type, kind: "resource_request", summary: "Prepare records", required_resource: name }, done));
  await f.dispatch();
  const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
  const actionId = "action:" + signalId;
  const claim = async () => expect(await f.store.claimForemanMessage(inbox, "turn")).toBeDefined();
  const finish = async () => {
    if (f.sync) f.sync.finishForemanTurn(inbox, { businessStatus: "applied", claimToken: "turn" });
    else await f.asyncStore!.replyForemanMessage(inbox, "ready", {}, "turn", "applied");
    return f.store.getForemanMessage(inbox);
  };
  const publish = (id: string) => {
    const sourceRef = "cas://sha256:" + "a".repeat(64);
    return f.store.createBusinessUnit({ id, businessSystemId: f.system.id, projectId: f.project.id, kind: "machine",
      name: "Render", status: "ready", machineRef: sourceRef, metadata: { authoredMachine: { sourceRef, entrypoint: "main.ts", access: "system" } } });
  };
  const grant = (operation: string, resourceId: string, binding = name, signal = signalId) => businessResourceRoutes(
    new Request("https://factory.example/api/v1/factory/resources/" + operation, { method: "POST",
      body: JSON.stringify({ name: binding, kind: "machine", resourceId, signalId: signal, unitId: f.unit.id, systemId: f.system.id }) }),
    { store: f.store, inboxId: inbox, readSecret: async () => undefined, dispatch: () => { throw Error("premature dispatch"); } });
  return { ...f, claim, finish, publish, grant, actionId, inbox, signalId };
}

test("ordinary resource waits require a matching live grant and preserve pause on retry", async () => {
  for (const mode of ["sync", "async"] as const) {
    const f = await ordinaryWait(mode, "render");
    try {
      await f.claim();
      await f.publish("render");
      await f.publish("other");
      expect((await f.grant("resolve", "render", "render", "different")).status).toBe(409);
      expect((await f.grant("bind", "other", "unrelated")).status).toBe(200);
      expect((await f.grant("resolve", "render")).status).toBe(200);
      expect((await f.grant("revoke", "render")).status).toBe(200);
      expect(await f.finish()).toMatchObject({ status: "done", businessStatus: "blocked_input", businessReason: "operator-resource-unverified" });
      expect(await f.row()).toMatchObject({ status: "waiting_resources", attempt: 1 });
      expect((await f.actions())[0].status).toBe("waiting_human");
      expect(await f.store.resumeForemanAction(f.run.id, f.id, f.inbox)).toBeUndefined();
      expect(await f.store.retryWaitingForemanAction(f.run.id, f.id, f.actionId)).toMatchObject({ id: f.inbox, status: "queued" });
      await f.claim();
      await f.store.pauseBusinessRun(f.run.id);
      expect((await f.grant("bind", "render")).status).toBe(200);
      expect(await f.finish()).toMatchObject({ businessStatus: "applied", businessReason: "operator-resource-paused" });
      expect(await f.row()).toMatchObject({ status: "paused", attempt: 1 });
      expect(await f.store.getActionReceipt(f.actionId)).toMatchObject({ outcome: "applied", result: {
        attempt: 1, bindings: [{ name: "render", kind: "machine", resourceId: "render" }] } });
      await f.store.resumeBusinessRun(f.run.id);
      expect(await f.row()).toMatchObject({ status: "queued", attempt: 1 });
    } finally { await f.close(); }
  }
});

test("a new Machine under the old binding name cannot release the frozen primary wait", async () => {
  for (const mode of ["sync", "async"] as const) {
    const f = await ordinaryWait(mode, "old:machine");
    try {
      const contract = { unitId: "collector", stageKey: "collect", purpose: "collect", name: "Collector", inputs: [], outputs: [],
        automation: { preferredMode: "script" }, primaryOperatorId: f.unit.id, primaryMachineId: "old:machine" };
      await f.store.db.query("UPDATE unit_runs SET production_contract=? WHERE id=?").run(JSON.stringify(contract), f.id);
      await f.claim();
      await f.publish("replacement");
      const architecture = { schemaVersion: "mao.business-architecture/1", systemId: f.system.id, revisionId: "edited",
        units: [{ ...contract, primaryMachineId: "replacement" }], conversions: [] };
      await f.store.db.query("UPDATE business_systems SET metadata=? WHERE id=?")
        .run(JSON.stringify({ productionArchitecture: architecture }), f.system.id);
      expect((await f.grant("resolve", "replacement")).status).toBe(409);
      expect((await f.grant("bind", "replacement")).status).toBe(200);
      expect(await f.finish()).toMatchObject({ businessStatus: "blocked_input", businessReason: "operator-resource-rebuild-required" });
      expect(await f.store.db.query("SELECT * FROM business_resource_resolutions WHERE signal_id=?").all(f.signalId)).toHaveLength(0);
      await f.store.db.query("UPDATE action_requests SET status='applied' WHERE id=?").run(f.actionId);
      await f.store.db.query("UPDATE action_receipts SET outcome='applied' WHERE action_id=?").run(f.actionId);
      await f.store.db.query("UPDATE foreman_outbox SET business_status='applied' WHERE id=?").run(f.inbox);
      await f.store.recoverAppliedForemanActions();
      expect(await f.row()).toMatchObject({ status: "waiting_resources", attempt: 1 });
    } finally { await f.close(); }
  }
});

test("primary publication can resume the exact frozen request but never a later attempt", async () => {
  for (const mode of ["sync", "async"] as const) {
    for (const stale of [false, true]) {
      const f = await ordinaryWait(mode, "source:machine");
      try {
        const contract = { unitId: "collector", primaryOperatorId: f.unit.id, primaryMachineId: "source:machine", outputs: [] };
        await f.store.db.query("UPDATE unit_runs SET production_contract=? WHERE id=?").run(JSON.stringify(contract), f.id);
        await f.claim();
        await f.publish("source:machine");
        if (stale) await f.store.db.query("UPDATE unit_runs SET attempt=2 WHERE id=?").run(f.id);
        const outcome = await f.finish();
        expect(outcome?.businessStatus).toBe(stale ? "blocked_input" : "applied");
        expect(await f.row()).toMatchObject(stale ? { status: "waiting_resources", attempt: 2 } : { status: "queued", attempt: 1 });
        expect((await f.actions())[0].status).toBe(stale ? "open" : "applied");
      } finally { await f.close(); }
    }
  }
});

test("structured browser request waits for both grants and respects run pause", async () => {
  for (const mode of ["sync", "async"] as const) {
    const args = {name:"SITE_USER",entry:"https://service.example/login",purpose:"读取搜索结果",machineId:"render"};
    const f = await fixture(mode,()=>output({type:"mao.operator_signal",kind:"resource_request",browserAuthorization:args},done));
    try {
      await f.dispatch();
      const [action] = await f.actions();
      const [card] = await f.store.listHumanActionCards();
      expect(card).toMatchObject({kind:"browser_authorization",status:"open"});
      expect(await f.store.getForemanMessage(action.foreman_inbox_id)).toMatchObject({status:"queued"});
      const db = f.store.db;
      await db.query("UPDATE browser_authorizations SET status='finishing' WHERE id=?").run(action.source_id);
      const complete = () => completeBrowserResource(f.store,{signalId:action.source_id,name:args.name,accountId:String(card.payload.accountId)});
      expect(await complete()).toEqual([]);
      expect((await f.row())?.status).toBe("waiting_resources");
      await f.store.pauseBusinessRun(f.run.id);
      const sourceRef = "cas://sha256:"+"a".repeat(64);
      await f.store.createBusinessUnit({id:"render",businessSystemId:f.system.id,projectId:f.project.id,
        kind:"machine",name:"Render",status:"ready",machineRef:sourceRef,
        metadata:{authoredMachine:{sourceRef,entrypoint:"main.ts",access:"system"}}});
      await f.store.claimForemanMessage(action.foreman_inbox_id,"grant");
      const resolve = (name:string) => businessResourceRoutes(new Request("https://factory.example/api/v1/factory/resources/resolve",
        {method:"POST",body:JSON.stringify({name,kind:"machine",resourceId:"render",signalId:action.source_id})}),
        {store:f.store,inboxId:action.foreman_inbox_id,readSecret:async()=>undefined,dispatch:()=>{throw Error("paused");}});
      expect((await resolve(args.name)).status).toBe(409);
      expect((await resolve("render")).status).toBe(200);
      expect(await complete()).toEqual([]);
      expect(await f.row()).toMatchObject({status:"paused",attempt:1});
      expect(await f.store.resumeBusinessRun(f.run.id)).toBeDefined();
      expect(await f.row()).toMatchObject({status:"queued",attempt:1});
      expect(await complete()).toEqual([]);
    } finally { await f.close(); }
  }
});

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

  test(`${mode} Foreman can only answer the current Operator question once through its mailbox`, async () => {
    const prompts: string[] = [];
    const f = await fixture(mode, (argv, opts) => {
      prompts.push(JSON.stringify([argv, opts.stdin]));
      return output(question, done);
    });
    await f.dispatch();
    const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
    const replies: unknown[] = [];
    const wakes: string[] = [];
    let task = "";
    const foreman = await foremanFixture(f, async (argv, opts) => {
      task = JSON.stringify([argv, opts.stdin]);
      for (const args of [{ signalId: "other", value: "USD" }, { signalId, value: "GBP" }, { signalId, value: "USD" },
        { signalId, value: "USD" }, { signalId, value: "EUR" }]) {
        replies.push(await request("business.question.answer", args, { ctl: opts.foremanMailbox!, timeoutMs: 3000, pollIntervalMs: 10 }));
      }
      return output(done);
    }, wakes);
    try {
      await foreman.dispatch(inbox);
      expect(task).toContain("business.question.answer");
      expect(task).toContain("Dollar");
      expect(replies).toMatchObject([
        { ok: false, error: { code: "OPERATOR_QUESTION_STALE" } },
        { ok: false, error: { code: "OPERATOR_QUESTION_OPTION_INVALID" } },
        { ok: true, result: { signalId, answer: "USD", source: "foreman" } },
        { ok: true, result: { signalId, answer: "USD" } },
        { ok: false, error: { code: "OPERATOR_QUESTION_ANSWER_CONFLICT" } },
      ]);
      expect(wakes).toEqual([f.run.id]);
      expect((await f.row())?.status).toBe("queued");
      expect(await f.store.getOperatorQuestionAnswers(f.id, 1)).toMatchObject([{ signalId, answer: "USD", source: "foreman" }]);
      expect(await f.store.getOperatorQuestionAnswers(f.id, 2)).toEqual([]);
      await f.dispatch();
      expect(prompts[1]).toContain("questionAnswers");
      expect(prompts[1]).toContain("USD");
      expect(await f.actions()).toHaveLength(2);
    } finally { await foreman.close(); await f.close(); }
  });

  test(`${mode} only explicitly linked human answers resume the original attempt and retain completed outputs`, async () => {
    const f = await fixture(mode, () => output(question, done));
    await f.dispatch();
    const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
    await f.store.db.query("UPDATE unit_runs SET outputs=? WHERE id=?").run('["artifact-1"]', f.id);
    let turn = 0;
    const foreman = await foremanFixture(f, () => output(++turn === 1 ? question : { ...question, signalId }, done));
    try {
      await foreman.dispatch(inbox);
      const getOpen = async () => (await f.store.listHumanActionCards()).find(card => card.sourceRef === inbox && card.status === "open")!;
      const answer = (id: string, token: string, value = "USD") => f.store.answerForemanQuestion(id, token, { action: "select", value }, "tester");
      const generic = await getOpen();
      const claim = (await f.store.claimHumanActionCard(generic.id, "tester"))!;
      expect((await answer(generic.id, claim.claimToken!))?.operatorRunId).toBeUndefined();
      expect((await f.row())?.status).toBe("waiting_resources");
      await foreman.dispatch(inbox);
      const linked = await getOpen();
      expect(linked.payload).toMatchObject({ operatorSignalId: signalId, operatorAttempt: 1, round: 2, options: question.options, allowCustomInput: false });
      expect((await answer(generic.id, claim.claimToken!))?.dispatchId).toBeUndefined();
      expect((await f.row())?.status).toBe("waiting_resources");
      const claimed = (await f.store.claimHumanActionCard(linked.id, "tester"))!;
      const receipt = await answer(linked.id, claimed.claimToken!);
      expect(receipt).toMatchObject({ operatorRunId: f.run.id, dispatchId: inbox });
      expect((await answer(linked.id, claimed.claimToken!))?.operatorRunId).toBeUndefined();
      expect(await answer(linked.id, claimed.claimToken!, "EUR")).toBeUndefined();
      await f.store.recoverAppliedForemanActions();
      expect(await f.row()).toMatchObject({ status: "queued", outputs: ["artifact-1"] });
      expect(await f.store.getOperatorQuestionAnswers(f.id, 1)).toMatchObject([{ signalId, answer: "USD", source: "human" }]);
      expect((await f.store.getForemanMessage(inbox))?.text).toContain("USD");
    } finally { await foreman.close(); await f.close(); }
  });

  test(`${mode} question replay, stale attempts and lost cards cannot silently complete a wait`, async () => {
    const f = await fixture(mode, () => output(question, done));
    try {
      await f.dispatch();
      const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
      const ask = (token: string, requestId: string, detail: string, linked = false) => f.store.pauseForForemanQuestion(
        inbox, token, { ...question, detail, requestId, allowCustomInput: false, ...(linked && { signalId }) }, f.system.id, f.project.id);
      const claim = async (token: string) => expect(await f.store.claimForemanMessage(inbox, token)).toBeDefined();
      await claim("first");
      await expect(Promise.resolve().then(() => ask("expired", "item-1", "Item 1"))).rejects.toThrow("FOREMAN_QUESTION_CLAIM_LOST");
      expect((await f.store.listHumanActionCards()).filter(card => card.sourceRef === inbox)).toHaveLength(0);
      for (const i of [1, 2]) {
        const token = i === 1 ? "first" : "second";
        if (i === 2) {
          await claim(token);
          expect(await ask(token, "item-1", "Item 1")).toMatchObject({ paused: false, answer: "USD" });
        }
        expect(await ask(token, "item-" + i, "Item " + i)).toMatchObject({ paused: true });
        await f.store.listQueuedForemanMessageIds();
        const card = (await f.store.listHumanActionCards()).find(card => card.sourceRef === inbox && card.status === "open")!;
        expect(card.detail).toBe("Item " + i);
        const claimed = (await f.store.claimHumanActionCard(card.id, "tester"))!;
        expect(await f.store.answerForemanQuestion(card.id, claimed.claimToken!, { action: "select", value: "USD" }, "tester")).toBeDefined();
      }
      await claim("third");
      expect(await ask("third", "item-2", "Item 2")).toMatchObject({ paused: false, answer: "USD" });
      expect(await ask("third", "item-3", "Item 2", true)).toMatchObject({ paused: true });
      const open = (await f.store.listHumanActionCards()).find(card => card.sourceRef === inbox && card.status === "open")!;
      const card = (await f.store.claimHumanActionCard(open.id, "tester"))!;
      await f.store.db.query("UPDATE unit_runs SET attempt=attempt+1 WHERE id=?").run(f.id);
      expect(await f.store.answerForemanQuestion(card.id, card.claimToken!, { action: "select", value: "USD" }, "tester")).toBeUndefined();
      expect((await f.row())?.status).toBe("waiting_resources");
      await f.store.cancelHumanActionCard(card.id, "tester");
      expect(await f.store.listQueuedForemanMessageIds()).toContain(inbox);
    } finally { await f.close(); }
  });

  test(`${mode} an unrelated applied turn leaves the question retriable`, async () => {
    const f = await fixture(mode, () => output(question, done));
    try {
      await f.dispatch();
      const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
      await f.store.claimForemanMessage(inbox, "turn");
      if (f.sync) f.sync.finishForemanTurn(inbox, { claimToken: "turn", businessStatus: "applied" });
      else await f.asyncStore!.replyForemanMessage(inbox, "Use USD", {}, "turn", "applied");
      expect(await f.store.resumeForemanAction(f.run.id, f.id, inbox)).toBeUndefined();
      expect((await f.row())?.status).toBe("waiting_resources");
      await f.store.pauseBusinessRun(f.run.id);
      expect(await f.store.retryWaitingForemanAction(f.run.id, f.id, "action:" + signalId)).toMatchObject({ id: inbox, status: "queued" });
      expect((await f.store.getBusinessRun(f.run.id))?.status).toBe("paused");
      await f.store.resumeBusinessRun(f.run.id);
      expect((await f.row())?.status).toBe("waiting_resources");
      expect(await f.store.retryWaitingForemanAction(f.run.id, f.id, "action:" + signalId)).toMatchObject({ id: inbox, status: "queued" });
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

test("business pause preserves unresolved waits and holds accepted answers until an explicit resume", { timeout: 20_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    for (const source of ["human", "foreman", "cancel"] as const) {
      const prompts: string[] = [];
      const f = await fixture(mode, (argv, opts) => {
        prompts.push(JSON.stringify([argv, opts.stdin]));
        return prompts.length === 1 ? output(question, done) : output(done);
      });
      try {
        await f.dispatch();
        const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
        const snapshot = () => f.store.db.query("SELECT status,attempt,error,waiting_foreman_id,session_id,outputs FROM unit_runs WHERE id=?").get(f.id);
        await f.store.db.query("UPDATE unit_runs SET outputs=? WHERE id=?").run('["artifact-1"]', f.id);
        const waiting = await snapshot();
        expect(waiting).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action", waiting_foreman_id: inbox });
        await f.store.pauseBusinessRun(f.run.id);
        expect(await snapshot()).toEqual(waiting);
        if (source === "cancel") {
          // A database paused by a previous release still has the original waiting inbox.
          await f.store.db.query("UPDATE unit_runs SET status='paused',error='run-paused' WHERE id=?").run(f.id);
        }
        await f.store.resumeBusinessRun(f.run.id);
        await f.dispatch();
        expect(await snapshot()).toEqual(waiting);
        expect(prompts).toHaveLength(1);
        await f.store.pauseBusinessRun(f.run.id);
        expect(await f.store.claimForemanMessage(inbox, "answer")).toBeDefined();
        if (source === "cancel") {
          await f.store.cancelBusinessRun(f.run.id);
          await f.store.retryBusinessRun(f.run.id);
          expect(await f.row()).toMatchObject({ status: "queued", attempt: 2 });
          expect(await f.store.getActionRequest("action:" + signalId)).toMatchObject({ status: "cancelled" });
          await expect((async () => f.store.answerOperatorQuestion(inbox, "answer", signalId, "EUR"))()).rejects.toThrow("OPERATOR_QUESTION_STALE");
          expect(await f.store.getOperatorQuestionAnswers(f.id, 2)).toEqual([]);
          continue;
        }
        if (source === "human") {
          const result = await f.store.pauseForForemanQuestion(inbox, "answer", { ...question, signalId, allowCustomInput: false }, f.system.id, f.project.id);
          expect(result.paused).toBe(true);
          const card = (await f.store.listHumanActionCards()).find(card => card.sourceRef === inbox)!;
          const claimed = (await f.store.claimHumanActionCard(card.id, "tester"))!;
          const answered = await f.store.answerForemanQuestion(card.id, claimed.claimToken!, { action: "select", value: "EUR" }, "tester");
          expect(answered?.dispatchId).toBe(inbox);
          expect(answered?.operatorRunId).toBeUndefined();
        } else {
          expect(await f.store.answerOperatorQuestion(inbox, "answer", signalId, "EUR")).toMatchObject({ resumed: false });
        }
        await f.store.recoverAppliedForemanActions();
        await f.store.retryBusinessRun(f.run.id);
        expect((await f.store.getBusinessRun(f.run.id))?.status).toBe("paused");
        expect(await snapshot()).toMatchObject({ status: "paused", attempt: 1, waiting_foreman_id: null, outputs: '["artifact-1"]' });
        expect(await f.store.getOperatorQuestionAnswers(f.id, 1)).toMatchObject([{ signalId, answer: "EUR", source }]);
        expect(await f.store.listRecoverableBusinessRunIds()).not.toContain(f.run.id);
        expect(await f.store.claimUnitRun(f.run.id, f.unit.id, "premature")).toBeUndefined();
        await f.dispatch();
        expect(prompts).toHaveLength(1);
        await f.store.resumeBusinessRun(f.run.id);
        await f.dispatch();
        expect(prompts).toHaveLength(2);
        expect(prompts[1]).toContain("EUR");
        expect(prompts[1]).toContain("artifact-1");
      } finally { await f.close(); }
    }
  }
});

test("a permission grant during business pause settles the exact wait without dispatching", async () => {
  for (const mode of ["sync", "async"] as const) {
    let starts = 0;
    const f = await fixture(mode, () => ++starts === 1 ? output({
      type: "mao.operator_signal", kind: "permission_request", summary: "Allow tool", required_resource: "source-write",
    }, done) : output(done));
    try {
      await f.dispatch();
      const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
      await f.store.pauseBusinessRun(f.run.id);
      await f.store.resumeBusinessRun(f.run.id);
      expect(await f.row()).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
      expect(await f.store.resumeForemanAction(f.run.id, f.id, inbox)).toBeUndefined();
      await f.store.pauseBusinessRun(f.run.id);
      const grant = { targetId: f.unit.id, unitRunId: f.id, signalId, businessSystemId: f.system.id, grant: { sourceWrite: true } };
      const result = f.sync ? new RuntimeRevisionStore(f.sync).grantOperatorPermission(grant)
        : await f.asyncStore!.grantOperatorPermission(grant);
      expect(result.dispatchRunIds).toEqual([]);
      expect(await f.row()).toMatchObject({ status: "paused", attempt: 1 });
      expect((await f.store.getBusinessRun(f.run.id))?.status).toBe("paused");
      expect((await f.store.getActionReceipt("action:" + signalId))?.outcome).toBe("applied");
      await f.dispatch();
      expect(starts).toBe(1);
      await f.store.resumeBusinessRun(f.run.id);
      expect(await f.row()).toMatchObject({ status: "queued", attempt: 1 });
      await f.dispatch();
      expect(starts).toBe(2);
    } finally { await f.close(); }
  }
});

test("secret and capability resolutions stay paused while active sessions still resume from their checkpoint", async () => {
  for (const mode of ["sync", "async"] as const) {
    for (const reason of ["waiting-project-secrets", "SANDBOX_GRANT_UNSUPPORTED", "active"] as const) {
      const f = await fixture(mode, () => output(done));
      try {
        const claimed = (await f.store.claimUnitRun(f.run.id, f.unit.id, "checkpoint"))!;
        let requestId: string | undefined;
        if (reason === "waiting-project-secrets") {
          if (f.sync) {
            const secret = f.sync.createSecretRequest({ projectId: f.project.id, name: "BILLING_KEY", vaultRef: "vault://test/secret" });
            f.sync.linkUnitSecret(claimed.id, secret.id);
            requestId = secret.id;
          } else requestId = (await f.asyncStore!.requestUnitSecret(claimed, f.project.id, "BILLING_KEY", {}))!.id;
        }
        if (reason !== "active") {
          await f.store.completeUnitRun(f.id, "waiting_resources", [], reason, f.sync ? undefined : "checkpoint");
          await f.store.pauseBusinessRun(f.run.id);
          await f.store.resumeBusinessRun(f.run.id);
          expect(await f.row()).toMatchObject({ status: "waiting_resources", error: reason, attempt: 1, sessionId: "checkpoint" });
        }
        await f.store.pauseBusinessRun(f.run.id);
        if (requestId) {
          await f.store.markSecretAvailable(requestId);
          expect(await f.store.resumeResourceRuns(requestId)).toEqual([]);
        } else if (reason === "SANDBOX_GRANT_UNSUPPORTED") {
          if (f.sync) new RuntimeRevisionStore(f.sync);
          expect(await f.store.resolveCapabilityRun(f.id, "narrow_grant", {})).toEqual([]);
        } else {
          expect(await f.row()).toMatchObject({ status: "paused", error: "run-paused", sessionId: "checkpoint" });
        }
        expect((await f.store.getBusinessRun(f.run.id))?.status).toBe("paused");
        expect((await f.row())?.status).toBe("paused");
        expect(await f.store.claimUnitRun(f.run.id, f.unit.id, "too-early")).toBeUndefined();
        await f.store.resumeBusinessRun(f.run.id);
        expect(await f.row()).toMatchObject({ status: "queued", attempt: 1 });
        if (reason === "active") expect((await f.row())?.sessionId).toBe("checkpoint");
      } finally { await f.close(); }
    }
  }
});

test("run cancellation and retry retire pending questions, clarification cards and obsolete sessions", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    for (const scenario of ["linked", "clarification", "resource", "failed-run", "claimed"] as const) {
      const signal = scenario === "resource" ? { type: question.type, kind: "resource_request", summary: "Prepare records" } : question;
      const f = await fixture(mode, () => output(signal, done));
      try {
        await f.dispatch();
        const [{ foreman_inbox_id: inbox, source_id: signalId }] = await f.actions();
        if (f.sync) {
          expect(f.sync.claimForemanMessage(inbox, "old-turn")).toBeDefined();
          f.sync.saveForemanSession("unrelated", "keep", "another-inbox");
        } else {
          const store = f.asyncStore!;
          await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", baseUrl: "", mode: "session" });
          const profile = (await store.listHarnessProfiles()).find(item => item.role === "foreman")!;
          expect(await store.claimForemanExecution(inbox, "old-turn", { systemId: f.system.id, projectId: f.project.id }, profile)).toBeDefined();
          expect(await store.saveForemanExecutionSession(inbox, "old-turn", "obsolete")).toBe(true);
          await store.db.query("INSERT INTO async_foreman_sessions(scope_key,source_inbox_id,official_session_id) VALUES (?,?,?)")
            .run("unrelated", "another-inbox", "keep");
        }
        const ask = () => f.store.pauseForForemanQuestion(inbox, "old-turn", {
          ...question, allowCustomInput: false, ...(["linked", "failed-run"].includes(scenario) && { signalId }),
        }, f.system.id, f.project.id, { profileId: "current", sessionId: "obsolete" });
        if (scenario !== "claimed") expect((await ask()).paused).toBe(true);
        const card = (await f.store.listHumanActionCards()).find(item => item.sourceRef === inbox);
        if (scenario !== "claimed") expect(card).toBeDefined();
        const claimed = card && await f.store.claimHumanActionCard(card.id, "tester");
        if (card) expect(claimed?.claimToken).toBeDefined();
        if (scenario === "failed-run") {
          // A sibling branch can fail while this Operator is still waiting.
          await f.store.db.query("UPDATE business_runs SET status='failed' WHERE id=?").run(f.run.id);
        } else {
          await f.store.cancelBusinessRun(f.run.id);
          expect((await f.store.getForemanMessage(inbox))?.status).toBe("cancelled");
        }
        await f.store.retryBusinessRun(f.run.id);
        expect(await f.row()).toMatchObject({ status: "queued", attempt: 2 });
        expect((await f.actions()).find(action => action.source_id === signalId)?.status).toBe("cancelled");
        expect((await f.store.listOperatorSignals(f.system.id)).find(item => item.id === signalId)?.status).toBe("cancelled");
        expect((await f.store.getForemanMessage(inbox))?.status).toBe("cancelled");
        expect(await f.store.retryCancelledForemanTurn(inbox)).toMatchObject({ code: "FOREMAN_RETRY_SOURCE_INACTIVE" });
        await expect(Promise.resolve().then(ask)).rejects.toThrow("FOREMAN_QUESTION_CLAIM_LOST");
        if (f.sync) {
          expect(f.sync.foremanSession("current")).toBeUndefined();
          expect(f.sync.foremanSession("unrelated")).toBe("keep");
        } else {
          const rows = await f.store.db.query("SELECT official_session_id FROM async_foreman_sessions WHERE official_session_id IS NOT NULL OR inbox_id IS NOT NULL").all();
          expect(rows).toEqual([{ official_session_id: "keep" }]);
          expect((await f.asyncStore!.getForemanExecution(inbox))?.resumeId).toBeUndefined();
        }
        await f.dispatch();
        expect(await f.row()).toMatchObject({ status: "waiting_resources", attempt: 2 });
        const next = (await f.actions()).find(action => action.status === "open")!;
        expect(next.foreman_inbox_id).not.toBe(inbox);
        if (claimed) {
          expect((await f.store.listHumanActionCards()).find(item => item.id === claimed.id)?.status).toBe("cancelled");
          expect(await f.store.answerForemanQuestion(claimed.id, claimed.claimToken!, { action: "select", value: "USD" }, "tester")).toBeUndefined();
        }
        expect(await f.store.getOperatorQuestionAnswers(f.id, 2)).toEqual([]);
        expect((await f.store.getForemanMessage(inbox))?.status).toBe("cancelled");
        expect((await f.store.getForemanMessage(next.foreman_inbox_id))?.status).toBe("queued");
        expect((await f.row())?.status).toBe("waiting_resources");
      } finally { await f.close(); }
    }
  }
});

test("question cards separate identical text across rounds and replay the same named request", () => {
  const data = { ...question, requestId: "item-1", allowCustomInput: false };
  const now = new Date().toISOString();
  const first = questionCardInput("inbox", data, [], now).input!;
  const card = { ...first, id: "first", correlationId: "correlation", status: "answered" as const,
    answer: { value: "USD" }, createdAt: now, updatedAt: now };
  expect(questionCardInput("inbox", data, [card], now).previous?.answer?.value).toBe("USD");
  expect(() => questionCardInput("inbox", { ...data, detail: "another item" }, [card], now)).toThrow("FOREMAN_QUESTION_REQUEST_CONFLICT");
  const next = questionCardInput("inbox", { ...data, requestId: "item-2" }, [card], now).input!;
  expect(next.idempotencyKey).not.toBe(first.idempotencyKey);
  expect(next.payload.round).toBe(2);
  const anonymous = questionCardInput("inbox", question, [], now).input!;
  expect(questionCardInput("inbox", { ...question, detail: "Item 2" }, [], now).input!.idempotencyKey).not.toBe(anonymous.idempotencyKey);
  expect(questionCardInput("inbox", question, [card], now).input!.idempotencyKey).not.toBe(anonymous.idempotencyKey);
});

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

test("Foreman reports only the committed resource disposition even when the Harness claims success", async () => {
  for (const mode of ["sync", "async"] as const) {
    const f = await ordinaryWait(mode, "DATA_SOURCE");
    const wakes: string[] = [];
    const claim = "资源已绑定，业务验收已通过。";
    const foreman = await foremanFixture(f, () => output(
      { type: "assistant", message: { content: [{ type: "text", text: claim }] } },
      { type: "result", text: claim }), wakes);
    try {
      const inboxId = f.inbox;
      await foreman.dispatch(inboxId);
      expect(await f.store.getForemanMessage(inboxId)).toMatchObject({
        status: "done", businessStatus: "blocked_input", businessReason: "operator-resource-unverified",
      });
      const replies = (await f.store.listTalkMessages()).filter(item => item.role === "foreman" && item.metadata.inbox_id === inboxId);
      expect(replies).toHaveLength(1);
      expect(replies[0].body).toContain("仍在等待资源");
      expect(replies[0].body).not.toContain(claim);
      const events = (await f.store.eventsAfter()).filter(event => (event.data as { inboxId?: string }).inboxId === inboxId);
      expect(events.some(event => event.type === "foreman.session.text.delta" && JSON.stringify(event.data).includes(claim))).toBe(true);
      expect(events.filter(event => event.type === "foreman.reply.delta").map(event => (event.data as { text: string }).text))
        .toEqual([replies[0].body]);
      expect(await f.row()).toMatchObject({ status: "waiting_resources", attempt: 1 });
      expect(wakes).toEqual([]);
    } finally { await foreman.close(); await f.close(); }
  }
});

test("Foreman wakes the resource owner once after a committed grant unless the run is paused", async () => {
  for (const mode of ["sync", "async"] as const) for (const paused of [false, true]) {
    const f = await ordinaryWait(mode, "render");
    const wakes: string[] = [];
    const foreman = await foremanFixture(f, async () => {
      await f.grant("resolve", "render");
      return output({ type: "assistant", text: "资源仍未就绪。" }, done);
    }, wakes);
    try {
      await f.publish("render");
      if (paused) await f.store.pauseBusinessRun(f.run.id);
      await foreman.dispatch(f.inbox);
      await foreman.dispatch(f.inbox);
      expect(wakes).toEqual(paused ? [] : [f.run.id]);
      expect(await f.row()).toMatchObject({ status: paused ? "paused" : "queued", attempt: 1 });
      const replies = (await f.store.listTalkMessages()).filter(item => item.role === "foreman" && item.metadata.inbox_id === f.inbox);
      expect(replies).toHaveLength(1);
      expect(replies[0].body).toContain(paused ? "仍处于暂停状态" : "已重新排队");
    } finally { await foreman.close(); await f.close(); }
  }
});

test("accepted resource rebuild releases the Foreman and reports the persisted replacement without waking the source", { timeout: 15000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const f = await ordinaryWait(mode, "old-machine");
    const wakes: string[] = [];
    let killed = false;
    let replacementId = "";
    const foreman = await foremanFixture(f, (_argv, opts) => {
      const stdout = new ReadableStream<Uint8Array>({ start(controller) {
        // Leave stdout open so only a valid rebuild receipt can release this turn.
        controller.enqueue(new TextEncoder().encode('{"type":"thread.started","thread_id":"rebuild"}\n'));
        void request("business.run.rebuild", { systemId: f.system.id, runId: f.run.id, unitRunId: f.id, attempt: 1 },
          { ctl: opts.foremanMailbox!, timeoutMs: 2500, pollIntervalMs: 5 }).catch(() => {});
      } });
      return { stdout, kill() { killed = true; } };
    }, wakes, async req => {
      const source = foremanMailboxRunVerification(req)!;
      const db = f.store.db;
      const replacement = f.sync ? f.sync.createBusinessRun(f.system.id)!
        : await f.asyncStore!.createBusinessRun({ businessSystemId: f.system.id });
      replacementId = replacement.id;
      // Simulate the accepted route's persisted link before the mailbox returns.
      await db.query(`INSERT INTO operator_run_rebuilds
        (source_run_id,source_unit_run_id,source_attempt,source_inbox_id,source_signal_id,run_id,unit_id,contract,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(source.runId, source.unitRunId, source.attempt, source.inboxId,
        f.signalId, replacementId, f.unit.id, "contract", new Date().toISOString());
      await db.query("UPDATE business_runs SET status='cancelled' WHERE id=?").run(source.runId);
      await db.query("UPDATE unit_runs SET status='cancelled',waiting_foreman_id=NULL WHERE run_id=?").run(source.runId);
      // A fast dispatch can finish before the Foreman records its reply.
      await db.query("UPDATE business_runs SET status='completed' WHERE id=?").run(replacementId);
      return Response.json({ id: replacementId, status: "queued", sourceRunId: f.run.id, sourceUnitRunId: f.id,
        sourceAttempt: 1, graphReleaseId: "release", idempotent: false }, { status: 202 });
    });
    try {
      const inboxId = f.inbox;
      await foreman.dispatch(inboxId);
      expect(killed).toBe(true);
      expect(wakes).toEqual([]);
      expect(await f.row()).toMatchObject({ status: "cancelled", attempt: 1 });
      expect(await f.store.getForemanMessage(inboxId)).toMatchObject({
        status: "done", businessStatus: "verification_pending", businessReason: "operator-resource-rebuilt",
      });
      const replies = (await f.store.listTalkMessages()).filter(item => item.role === "foreman" && item.metadata.inbox_id === inboxId);
      expect(replies).toHaveLength(1);
      expect(replies[0].body).toContain(replacementId);
      expect(replies[0].body).toContain("新运行已结束");
      expect(replies[0].body).not.toContain("业务验收已通过");
    } finally { await foreman.close(); await f.close(); }
  }
});

test("resource replies distinguish pause, queue, changed Machine, and verified replacement", () => {
  expect(resourceTurnReply({ status: "paused" })).toContain("仍处于暂停状态");
  expect(resourceTurnReply({ status: "queued" })).toContain("已重新排队");
  expect(resourceTurnReply({ status: "waiting", reason: "operator-resource-rebuild-required" })).toContain("重建运行");
  const replacement = { status: "rebuilt", replacementRunId: "replacement" } as const;
  for (const replacementStatus of ["queued", "running", "failed", "cancelled", "paused", "completed"]) {
    expect(resourceTurnReply({ ...replacement, replacementStatus })).not.toContain("业务验收已通过");
  }
  expect(resourceTurnReply({ ...replacement, verified: true })).toContain("业务验收已通过");
  const statuses = ["queued", "running", "failed", "cancelled", "paused", "completed"];
  for (const locale of locales) {
    const progress = statuses.map(replacementStatus => resourceTurnReply({ ...replacement, replacementStatus }, locale));
    expect(new Set(progress).size).toBe(statuses.length);
    expect(progress).not.toContain(resourceTurnReply({ ...replacement, verified: true }, locale));
    expect(progress.every(text => text.includes("replacement"))).toBe(true);
  }
  for (const status of ["queued", "paused", "waiting", "rebuilt", "appended"] as const) {
    expect(new Set(locales.map(locale => resourceTurnReply({ status }, locale))).size).toBe(9);
  }
});

test("resource replies keep the selected prompt language across a mid-turn settings change", async () => {
  for (const mode of ["sync", "async"] as const) {
    const f = await ordinaryWait(mode, "render");
    const foreman = await foremanFixture(f, async () => {
      setActivePlatformSettingsOverride({ promptLocale: "de-DE" });
      await f.grant("resolve", "render");
      return output({ type: "assistant", text: "unverified" }, done);
    });
    try {
      await f.publish("render");
      setActivePlatformSettingsOverride({ promptLocale: "ja-JP", uiLocale: "fr-FR" });
      await foreman.dispatch(f.inbox);
      const replies = (await f.store.listTalkMessages()).filter(item => item.role === "foreman" && item.metadata.inbox_id === f.inbox);
      expect(replies.map(item => item.body)).toEqual([resourceTurnReply({ status: "queued" }, "ja-JP")]);
    } finally {
      setActivePlatformSettingsOverride({});
      await foreman.close();
      await f.close();
    }
  }
});

async function pendingOrdinaryLogin(mode: "sync" | "async") {
  const name = "LOGIN_ACCOUNT";
  const f = await ordinaryWait(mode, name);
  await f.claim();
  const ticket = operatorLoginTicket({ id: f.signalId, projectId: f.project.id, businessSystemId: f.system.id },
    { name, purpose: "Read the requested page", entry: "https://service.example/login" });
  await f.store.db.query(ticket.sql).run(...ticket.params);
  await f.store.createHumanActionCard(ticket.card);
  const authorize = async () => {
    await f.store.db.query("UPDATE browser_authorizations SET status='finishing' WHERE id=?").run(f.signalId);
    return completeBrowserResource(f.store, { signalId: f.signalId, name, accountId: ticket.card.payload.accountId });
  };
  const replies = async () => (await f.store.listTalkMessages())
    .filter(item => item.role === "foreman" && item.metadata.inbox_id === f.inbox).map(item => item.body);
  return { ...f, authorize, replies };
}

test("ordinary browser confirmation before or after Foreman settlement preserves the card and resumes once", async () => {
  for (const mode of ["sync", "async"] as const) for (const early of [false, true]) {
    const f = await pendingOrdinaryLogin(mode);
    try {
      if (early) expect(await f.authorize()).toEqual([f.run.id]);
      const outcome = await f.finish();
      expect(outcome).toMatchObject({ status: "done", businessStatus: "applied",
        businessReason: early ? "operator-browser-queued" : "browser-authorization" });
      const replies = await f.replies();
      expect(replies).toHaveLength(1);
      expect(replies[0]).toContain(early ? "已确认网页登录授权" : "已发出「浏览器授权」卡");
      expect(replies[0]).not.toContain("尚未核实所需资源");
      if (!early) {
        expect((await f.actions())[0].status).toBe("waiting_human");
        expect(await f.store.getActionReceipt(f.actionId)).toBeUndefined();
        expect(await f.row()).toMatchObject({ status: "waiting_resources" });
        expect(await f.authorize()).toEqual([f.run.id]);
      }
      expect(await f.authorize()).toEqual([]);
      expect(await f.store.getForemanMessage(f.inbox)).toMatchObject({ businessReason: "operator-browser-queued" });
      expect(await f.row()).toMatchObject({ status: "queued", attempt: 1 });
      expect(await f.store.getActionReceipt(f.actionId)).toMatchObject({ outcome: "applied", reason: "operator-browser-queued" });
      expect((await f.store.eventsAfter()).filter(event => event.type === "run.unit.resumed")).toHaveLength(1);
    } finally { await f.close(); }
  }
});

test("ordinary browser approval cannot bypass missing or replaced primary Machine", async () => {
  for (const mode of ["sync", "async"] as const) for (const replaced of [false, true]) for (const early of [false, true]) {
    const f = await pendingOrdinaryLogin(mode);
    try {
      const contract = { unitId: "collector", stageKey: "collect", purpose: "collect", name: "Collector", inputs: [], outputs: [],
        automation: { preferredMode: "script" }, primaryOperatorId: f.unit.id, primaryMachineId: "original" };
      await f.store.db.query("UPDATE unit_runs SET production_contract=? WHERE id=?").run(JSON.stringify(contract), f.id);
      if (replaced) {
        await f.publish("replacement");
        const architecture = { schemaVersion: "mao.business-architecture/1", systemId: f.system.id, revisionId: "new",
          units: [{ ...contract, primaryMachineId: "replacement" }], conversions: [] };
        await f.store.db.query("UPDATE business_systems SET metadata=? WHERE id=?")
          .run(JSON.stringify({ productionArchitecture: architecture }), f.system.id);
      }
      if (!early) await f.finish();
      expect(await f.authorize()).toEqual([]);
      if (early) await f.finish();
      expect(await f.store.getForemanMessage(f.inbox)).toMatchObject({ status: "done", businessStatus: "blocked_input",
        businessReason: replaced ? "operator-resource-rebuild-required" : "operator-browser-machine-unavailable" });
      if (early) {
        const [body] = await f.replies();
        expect(body).toContain("已确认网页登录授权");
        expect(body).toContain(replaced ? "重建运行" : "主 Machine 尚未就绪");
      }
      expect(await f.authorize()).toEqual([]);
      expect(await f.row()).toMatchObject({ status: "waiting_resources", attempt: 1 });
      expect((await f.store.eventsAfter()).filter(event => event.type === "run.unit.resumed")).toHaveLength(0);
      expect(await f.store.retryWaitingForemanAction(f.run.id, f.id, f.actionId)).toMatchObject({ id: f.inbox, status: "queued" });
    } finally { await f.close(); }
  }
});
