import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import type { OfficialProcess, OfficialSpawn } from "../src/harness";
import { prepareProjectSources, type ProjectSourceMount } from "../src/project-source-mounts";
import { authoredProjectSourceFormat, readAuthoredProjectSourceArchive } from "../src/authored-project-source";
import { foremanCredential } from "../src/foreman-credentials";
import { FakeClock } from "../src/legacy/foundation";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { createAsyncApp } from "../src/async-server";
import { AsyncForemanCoordinator } from "../src/async-coordinators";
import { ForemanExperience } from "../src/foreman-experience";
import { OperatorSkills } from "../src/operator-skills";
import { readForemanTimeline } from "../src/foreman-timeline";
import { checkConversationTarget } from "../src/foreman-session-routes";
import { createForemanConversation, insertArbitrationSession } from "../src/foreman-sessions";
import { hash, requirements } from "../src/execution-model";
import type { MachineDevelopmentRecord } from "../src/machine-development";

function fakeProcess(lines: string[]): OfficialProcess {
  const body = new TextEncoder().encode(`${lines.join("\n")}\n`);
  return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
}

type MailboxReply = { id: string; ok: boolean; result: unknown; error: { code: string } | null };

async function cancelTurn(app: ReturnType<typeof createApp>, id: string): Promise<Response> {
  return app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${id}/cancel`, { method: "POST" }));
}

async function askMailbox(root: string, index: number, op: string, args: Record<string, unknown>): Promise<MailboxReply> {
  const id = "r-" + index.toString(16).padStart(32, "0");
  const request = join(root, "requests", id + ".json");
  await Bun.write(request + ".part", JSON.stringify({ id, op, args }));
  renameSync(request + ".part", request);
  const response = join(root, "responses", id + ".json");
  for (let attempt = 0; attempt < 100 && !existsSync(response); attempt++) await new Promise((done) => setTimeout(done, 10));
  return JSON.parse(await Bun.file(response).text());
}

test("Foreman timeline limits authorized turns and advances only through the captured event range", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", clock: new FakeClock(), dispatchWork: false });
  try {
    const { store } = app;
    const a = store.enqueueForemanTalk({ body: "A" }).envelope.id;
    const b = store.enqueueForemanTalk({ body: "B" }).envelope.id;
    const other = store.enqueueForemanTalk({ body: "Other" }).envelope.id;
    const path = `http://localhost/api/web/foreman/timeline?inboxId=${a}&inboxId=${b}`;
    const read = async (params: string) => (await app.fetch(new Request(path + params))).json() as Promise<{
      items: Array<{ seq: number; data: { inboxId: string; text: string } }>; cursor: number; hasMore: boolean;
    }>;
    for (let i = 0; i < 210; i++) store.appendEvent("foreman.reply.delta", { inboxId: other, text: "unrelated" });
    const high = store.appendEvent("operator.progress", {}).seq;
    const empty = await read("");
    expect(empty).toEqual({ items: [], cursor: high, hasMore: false });
    expect(await read("&after=" + high)).toEqual(empty);
    const concurrent = await readForemanTimeline(store.db, { ids: [a], after: 0, limit: 200 }, () => {
      store.appendEvent("foreman.reply.delta", { inbox_id: a, text: "first" });
      return true;
    });
    expect(concurrent).toEqual(empty);
    for (let i = 1; i <= 1000; i++) store.appendEvent("foreman.reply.delta", { inboxId: i % 2 ? b : a, text: String(i) });
    const end = store.appendEvent("foreman.reply.delta", { inboxId: other, inbox_id: a, text: "unrelated" }).seq;
    const page = await read(`&limit=1000&after=${high}`);
    expect(page.items).toHaveLength(1000);
    expect(page.items[0].data).toEqual({ inboxId: a, text: "first" });
    expect(page.items.at(-1)?.data).toEqual({ inboxId: b, text: "999" });
    expect(page.hasMore).toBe(true);
    expect(page.cursor).toBe(page.items.at(-1)?.seq!);
    const tail = await read(`&limit=1&after=${page.cursor}`);
    expect(tail.items.map(item => item.data)).toEqual([{ inboxId: a, text: "1000" }]);
    expect(tail.hasMore).toBe(false);
    expect(tail.cursor).toBe(end);
    expect((await app.fetch(new Request(path + "&limit=1001"))).status).toBe(400);
  } finally { await app.shutdown(); }
});

test("arbitration mailboxes inspect only their own candidates and record one advisory decision", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-arbitration-"));
    let revisionId = "";
    const replies: MailboxReply[] = [];
    const spawn: OfficialSpawn = async (_, options) => {
      const ask = async (op: string, input: Record<string, unknown> = {}) =>
        replies.push(await askMailbox(options.foremanMailbox!, replies.length + 1, op, input));
      await ask("business.run", { systemId: "other" });
      await ask("conflict.inspect", { caseId: "other" });
      await ask("conflict.inspect");
      await ask("conflict.inspect", { candidate: "foreign" });
      await ask("conflict.inspect", { candidate: revisionId });
      await ask("conflict.claim");
      await ask("conflict.decide", { decision: "adopt", candidate: revisionId });
      const input = { decision: "adopt", expectedGeneration: 1, reason: "Reviewed names and digests", candidate: revisionId };
      await ask("conflict.recommend", { ...input, expectedGeneration: 2 });
      await ask("conflict.recommend", { ...input, candidate: "foreign" });
      await ask("conflict.recommend", input);
      await ask("conflict.recommend", input);
      await ask("conflict.recommend", { ...input, reason: "Changed" });
      await ask("management.help", { op: "conflict.recommend" });
      await ask("management.help", { op: "business.run" });
      return fakeProcess([JSON.stringify({ type: "result", result: "已提交建议", session_id: "review-cursor" })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    const app = (sync ?? asynchronous)!;
    try {
      const store = await app.store;
      const { resources } = await app.management.start();
      const resourceId = "project:fixture";
      const checkout = async (requestId: string) => (await resources.checkout({ requestId, resourceId })).result.workspaceId;
      const first = await checkout("first"), other = await checkout("second"), third = await checkout("third");
      const write = async (workspaceId: string, requestId: string) => (await resources.write({ requestId, workspaceId,
        expectedDraft: null, changes: { "src/index.ts": requestId }, submit: true })).result;
      const direct = await write(first, "initial");
      const pending = await write(other, "competing");
      revisionId = pending.revisionId;
      const inboxId = pending.conflict!.inboxId!;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session", baseUrl: "" });
      if (sync) await sync.foreman.dispatch(inboxId);
      else {
        await asynchronous!.recoverQueuedWork();
        for (let i = 0; i < 300 && (await store.getForemanMessage(inboxId))?.status !== "done"; i++) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      }
      expect((await store.getForemanMessage(inboxId))?.status).toBe("done");
      expect(replies).toHaveLength(14);
      for (const index of [0,1,5,6]) expect(replies[index].error?.code).toBe("FOREMAN_ARBITRATION_SCOPE");
      expect(replies[2].result).toMatchObject({ resourceId, generation: 1, candidates: [revisionId] });
      expect(replies[3].error?.code).toBe("MANAGEMENT_CANDIDATE_REQUIRED");
      expect(replies[4].result).toMatchObject({ details: { candidate: revisionId, total: 1, changes: [{path: "src/index.ts"}] } });
      expect(replies[4].result).toMatchObject({details:{changes:[{beforeText:"initial",afterText:"competing"}]}});
      expect(replies[7].error?.code).toBe("MANAGEMENT_CONFLICT_MOVED");
      expect(replies[8].error?.code).toBe("MANAGEMENT_CANDIDATE_REQUIRED");
      expect(replies[9].result).toMatchObject({ replay: false, status: "pending_review" });
      expect(replies[10].result).toMatchObject({ replay: true });
      expect(replies[11].error?.code).toBe("MANAGEMENT_INTENT_REUSED");
      expect(replies[12].result).toMatchObject({ items: [{ available: true, scope: "arbitration" }] });
      expect(replies[13].result).toMatchObject({ items: [{ available: false }] });
      expect((await resources.resources())[0].head_id).toBe(direct.revisionId);
      expect((await resources.conflicts())[0]).toMatchObject({ state: "open", recommendation: { decision: "adopt", candidate: revisionId } });
      await write(third, "new-competition");
      expect((await resources.conflicts())[0]).not.toHaveProperty("recommendation");
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

test("assigned Foreman resolves a reviewed candidate once on both control planes without a human claim", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-resolve-"));
    let candidate = "", calls = 0;
    const replies: MailboxReply[] = [];
    const spawn: OfficialSpawn = async (_, options) => {
      calls++;
      const input = { decision: "adopt", expectedGeneration: 1, reason: "Verified both paths", candidate };
      const ask = async (op: string, args: Record<string,unknown> = {}) =>
        replies.push(await askMailbox(options.foremanMailbox!, replies.length + 1, op, args));
      await ask("conflict.inspect");
      await ask("conflict.resolve", input);
      await ask("conflict.inspect", { candidate });
      await ask("conflict.resolve", { ...input, expectedGeneration: 2 });
      await ask("conflict.resolve", { ...input, release: true });
      await ask("conflict.resolve", input);
      await ask("conflict.resolve", input);
      return fakeProcess([JSON.stringify({ type: "result", result: "已裁决", session_id: "resolve-cursor" })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    const app = (sync ?? asyncApp)!;
    try {
      const store = await app.store;
      const { resources, db } = await app.management.start();
      const resourceId = "project:resolve";
      const checkout = async (requestId: string) => (await resources.checkout({ requestId, resourceId })).result.workspaceId;
      const first = await checkout("first"), second = await checkout("second");
      const write = async (workspaceId: string, requestId: string) => (await resources.write({ requestId, workspaceId,
        expectedDraft: null, changes: { "src/index.ts": requestId }, submit: true })).result;
      await write(first, "original");
      const pending = await write(second, "candidate");
      candidate = pending.revisionId;
      const inboxId = pending.conflict!.inboxId!;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session", baseUrl: "" });
      if (sync) await sync.foreman.dispatch(inboxId);
      else {
        await asyncApp!.recoverQueuedWork();
        for (let i = 0; i < 300 && (await store.getForemanMessage(inboxId))?.status !== "done"; i++)
          await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(replies).toHaveLength(7);
      expect(replies[1].error?.code).toBe("MANAGEMENT_CANDIDATE_UNREVIEWED");
      expect(replies[3].error?.code).toBe("MANAGEMENT_CONFLICT_MOVED");
      expect(replies[4].error?.code).toBe("MANAGEMENT_DECISION_INVALID");
      expect(replies[5].result).toMatchObject({ status: "resolved", replay: false });
      expect(replies[6].result).toMatchObject({ status: "resolved", replay: true });
      expect((await store.getForemanMessage(inboxId))?.status).toBe("done");
      const [item] = await resources.conflicts();
      expect(item).toMatchObject({ state: "resolved", decision: { actor: "foreman", reason: "Verified both paths", candidate } });
      const [ref] = await resources.resources();
      expect(ref.generation).toBe(2);
      expect(await resources.files(ref.head_id)).toEqual(await resources.files(candidate));
      expect(await db.query("SELECT actor_id,session_id FROM management_revisions WHERE revision_id=?").get(ref.head_id))
        .toMatchObject({ actor_id: "foreman", session_id: item.sessionId });
      expect(await db.query("SELECT * FROM management_effects").all()).toHaveLength(0);
      expect(calls).toBe(1);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

test("both Foreman mailboxes prioritize real allocations and wait for the previous checkpoint before reassignment", {timeout:30000},async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-arbitrate-capacity-"));
    const replies:MailboxReply[]=[];
    const spawn:OfficialSpawn=async(_,options)=>{
      const ask=async(op:string,args:Record<string,unknown>={})=>
        replies.push(await askMailbox(options.foremanMailbox!,replies.length+1,op,args));
      const decision={decision:"prioritize",candidate:"waiting",expectedGeneration:1,reason:"Approved priority"};
      await ask("conflict.inspect");
      await ask("conflict.inspect",{candidate:"waiting"});
      await ask("conflict.resolve",decision);
      await ask("conflict.inspect",{candidate:"active"});
      await ask("conflict.resolve",decision);
      await ask("conflict.resolve",decision);
      return fakeProcess([JSON.stringify({type:"result",result:"已裁决",session_id:"capacity-review"})]);
    };
    const sync=mode==="sync"?createApp({dbPath:":memory:",legacyPath:":memory:",storageRoot:root,dispatchWork:false,
      runtime:{health:async()=>({available:true,platform:"linux",executable:"fixture",machine:null,rootless:null})},foreman:{spawn}}):undefined;
    const asyncApp=mode==="async"?createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},
      ensureRuntime:async()=>{},spawn}):undefined;
    const app=(sync??asyncApp)!;
    try {
      const store=await app.store;
      const {plane,resources}=await app.management.start();
      const ledger=plane.ledger;
      const [local]=await ledger.hosts();
      const submit=(taskId:string)=>ledger.submit({taskId,scope:"studio",action:"cas.verify",releaseId:"release",
        requirements:requirements({cpu:local.capability.cpu},"verify"),inputs:[hash("a"),hash("b")],
        operation:{kind:"verify"},recoveryClass:"checkpointable"});
      await submit("active");
      await ledger.dispatch();
      const first=(await ledger.task("active"))!.authority!;
      await ledger.transition(first,"accept");
      await ledger.transition(first,"start");
      await submit("waiting");
      await ledger.dispatch();
      expect((await ledger.task("waiting"))?.state).toBe("conflict");
      const [item]=await resources.conflicts();
      expect(item.candidates).toEqual(["active","waiting"]);
      await store.saveHarnessProfile({role:"foreman",runtime:"claude-code",model:"fixture",mode:"session",baseUrl:""});
      if(sync)await sync.foreman.dispatch(item.inboxId!);
      else {
        await asyncApp!.recoverQueuedWork();
        for(let i=0;i<300&&(await store.getForemanMessage(item.inboxId!))?.status!=="done";i++)
          await new Promise(resolve=>setTimeout(resolve,20));
      }
      expect(replies[2].error?.code).toBe("MANAGEMENT_CANDIDATE_UNREVIEWED");
      expect(replies[4]).toMatchObject({ok:true,result:{state:"resolved",replay:false}});
      expect(replies[5]).toMatchObject({ok:true,result:{state:"resolved",replay:true}});
      expect((await resources.conflicts())[0]).toMatchObject({state:"resolved",decision:{actor:"foreman",candidate:"waiting"}});
      await ledger.dispatch();
      expect((await ledger.task("active"))?.state).toBe("pausing");
      expect((await ledger.task("waiting"))?.state).toBe("queued");
      await ledger.seal(first,1);
      await ledger.transition(first,"pause");
      await ledger.dispatch();
      expect((await ledger.task("waiting"))?.state).toBe("allocated");
    } finally {await app.shutdown();await rm(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("named Foreman sessions drain reversed dispatches in durable order without running later turns", { timeout: 20_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-reverse-foreman-"));
    const seen: string[][] = [];
    const spawn: OfficialSpawn = async argv => {
      const index = seen.push(argv);
      return fakeProcess([JSON.stringify({ type: "result", result: "done", session_id: "cursor-" + index })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root,
      dispatchWork: false, foreman: { spawn } }) : undefined;
    const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      dispatchers: {} }) : undefined;
    const app = (sync ?? asyncApp)!;
    const coordinator = sync?.foreman ?? new AsyncForemanCoordinator({ store: await asyncApp!.store, spawn, foremanWorkspaceRoot: root });
    try {
      const store = await app.store;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session", baseUrl: "" });
      const session = await createForemanConversation(store.db, store.timestamp(), "Ordered");
      const enqueue = async (body: string) => (await store.enqueueForemanTalk({ body, metadata: { foreman_session_id: session } })).envelope.id;
      const a = await enqueue("first-message");
      const b = await enqueue("second-message");
      const c = await enqueue("later-message");
      await Promise.all([coordinator.dispatch(b), coordinator.dispatch(a), coordinator.dispatch(b)]);
      expect(seen).toHaveLength(2);
      expect(seen[0].at(-1)).toContain("first-message");
      expect(seen[0].at(-1)).not.toContain("second-message");
      expect(seen[1].at(-1)).toContain("second-message");
      expect(seen[1]).toContain("cursor-1");
      expect((await store.getForemanMessage(b))?.status).toBe("done");
      expect((await store.getForemanMessage(c))?.status).toBe("queued");
    } finally {
      if (asyncApp) await coordinator.close();
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

test("named Foreman sessions isolate history, cursors and parallel work under one profile", { timeout: 20_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-named-foreman-"));
    const seen: Array<{ argv: string[]; workspace?: string; contract?: string; tmp?: string }> = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const spawn: OfficialSpawn = async (argv, options) => {
      const index = seen.push({ argv, workspace: options.env.MAO_FOREMAN_WORKSPACE, contract: options.platformContractRoot, tmp: options.env.TMPDIR });
      await gate;
      return fakeProcess([
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "回复-" + index }] } }),
        JSON.stringify({ type: "result", result: "回复-" + index, session_id: "cursor-" + index }),
      ]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    const app = (sync ?? asynchronous)!;
    const request = (path: string, input?: object) => app.fetch(new Request("http://localhost/api/" + path,
      input ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {}));
    const session = (suffix = "", input?: object) => request("v1/foreman/sessions" + suffix, input);
    const waitFor = async (condition: () => boolean | Promise<boolean>) => {
      for (let n = 0; n < 250; n++) {
        if (await condition()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("Foreman fixture did not complete, invocation count " + seen.length);
    };
    try {
      const store = await app.store;
      const create = async (name: string) => {
        const response = await session("", { name });
        expect(response.status).toBe(201);
        const value = await response.json();
        expect(value).toMatchObject({ foremanId: "foreman", name, status: "active", planMode: false, kind: "chat" });
        return value.id as string;
      };
      expect((await session("", { id: "injected" })).status).toBe(400);
      const a = await create("A");
      const b = await create("B");
      expect(a).not.toEqual(b);
      expect((await (await session()).json()).items).toHaveLength(2);
      expect((await checkConversationTarget(store, false, a, undefined, undefined))?.status).toBe(403);
      if (asynchronous) {
        const db = (await asynchronous.store).db;
        const arb = await insertArbitrationSession(db, "case-1", store.timestamp());
        expect(await insertArbitrationSession(db, "case-1", store.timestamp())).toEqual(arb);
        expect((await request("web/talk", { text: "cross", foreman_session_id: arb })).status).toBe(409);
      }
      expect((await session("/" + a + "/plan-mode", { enabled: true })).status).toBe(200);
      expect((await (await session("/" + b)).json()).planMode).toBe(false);
      expect((await (await session("/" + a + "/plan-mode", { enabled: false })).json()).planMode).toBe(false);
      const enqueue = async (id: string, body: string) => (await store.enqueueForemanTalk({ body, metadata: { foreman_session_id: id } })).envelope.id;
      const x = await enqueue(a, "A-secret");
      const y = await enqueue(b, "B-secret");
      expect((await request("web/talk", { text: "cross", foreman_session_id: b, append_to_inbox_id: x })).status).toBe(409);
      expect((await session("/" + a + "/pause", {})).status).toBe(200);
      expect(await store.claimForemanMessage(x, "paused")).toBeUndefined();
      expect((await request("web/talk", { text: "paused", foreman_session_id: a })).status).toBe(409);
      expect((await session("/" + a + "/close", {})).status).toBe(409);
      expect((await session("/" + a + "/resume", {})).status).toBe(200);
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session", baseUrl: "" });
      const dispatch = (ids: string[]) => sync ? Promise.all(ids.map(id => sync.foreman.dispatch(id))) : asynchronous!.recoverQueuedWork();
      const first = dispatch([x, y]);
      await waitFor(() => seen.length === 2);
      expect((await (await session()).json()).items.filter((item: {running: boolean}) => item.running)).toHaveLength(2);
      for (const key of ["workspace", "contract", "tmp"] as const) {
        expect(seen[0][key]).toBeTruthy();
        expect(seen[0][key]).not.toEqual(seen[1][key]);
      }
      release();
      await first;
      for (const id of [x, y]) await waitFor(async () => (await store.getForemanMessage(id))?.status === "done");
      expect(await store.clearForemanSessions()).toBe(0);
      const z = await enqueue(a, "A-followup");
      await dispatch([z]);
      await waitFor(async () => (await store.getForemanMessage(z))?.status === "done");
      const ai = seen.findIndex(item => item.argv.at(-1)!.includes("A-secret"));
      expect(ai).toBeGreaterThanOrEqual(0);
      expect(seen[2].workspace).toEqual(seen[ai].workspace);
      expect(seen[2].argv).toContain("cursor-" + (ai + 1));
      expect(seen[2].argv.at(-1)).not.toContain("B-secret");
      const history = await (await session("/" + a)).json();
      expect(history.items).toHaveLength(2);
      expect(JSON.stringify(history)).not.toContain("B-secret");
      expect(JSON.stringify(history)).toContain("回复-" + (ai + 1));
      expect((await session("/" + a + "/close", {})).status).toBe(200);
      expect((await request("web/talk", { text: "closed", foreman_session_id: a })).status).toBe(409);
      expect((await session("/" + a + "/resume", {})).status).toBe(409);
    } finally {
      release();
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Foreman discovers, changes and reads back Machine application gateway mappings`, { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-machine-gateway-"));
    const temporaryListener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("fixture") });
    const temporaryAppListener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("fixture") });
    const sharedPort = temporaryListener.port;
    const appPort = temporaryAppListener.port;
    await Promise.all([temporaryListener.stop(true), temporaryAppListener.stop(true)]);
    const threadId = randomUUID();
    const replies: MailboxReply[][] = [];
    let machine: MachineDevelopmentRecord;
    let other: MachineDevelopmentRecord;
    const spawn: OfficialSpawn = async (_argv, options) => {
      const ask = (index: number, op: string, args: Record<string, unknown> = {}) => askMailbox(options.foremanMailbox!, index, op, args);
      const actual = await ask(1, "machine.gateway.settings.get");
      const help = await ask(2, "management.help", { op: "machine.gateway.settings.configure" });
      if (replies.length === 0) {
        replies.push([actual, help, await ask(3, "machine.gateway.settings.configure", { sharedPort })]);
      } else if (replies.length === 1) {
        const configured = await ask(3, "machine.gateway.settings.configure", { sharedPort });
        const target = { systemId: machine.businessSystemId, machineId: machine.machineId };
        const requested = await ask(4, "machine.dev.request", { ...target, reason: "Expose the fixture through the shared listener",
          scope: { path: "/foreman-gateway-fixture", port: appPort, onManagementPort: false, onSharedPort: true, access: "machine", publishers: [] } });
        const requestId = (requested.result as MachineDevelopmentRecord).state.pending!.id;
        const decision = await ask(5, "machine.dev.decide", { ...target, requestId, decision: "approve", reason: "Activate the fixture path" });
        const confirmed = await ask(6, "machine.gateway.settings.get");
        const path = `http://127.0.0.1:${sharedPort}/foreman-gateway-fixture/`;
        expect(await fetch(path).then(response => response.status)).toBe(503);
        expect(await fetch(`http://127.0.0.1:${appPort}/`).then(response => response.status)).toBe(503);
        replies.push([actual, help, configured, requested, decision, confirmed]);
      } else {
        replies.push([actual, help, await ask(3, "machine.gateway.settings.configure", { sharedPort: null }),
          await ask(4, "machine.dev.status", { systemId: other.businessSystemId, machineId: other.machineId })]);
      }
      const body = replies.length === 1 ? "<proposed_plan>Review Machine gateway settings.</proposed_plan>" : "Gateway checked";
      return fakeProcess([
        JSON.stringify({ type: "thread.started", thread_id: threadId }),
        JSON.stringify({ type: "item.started", item: { id: "tool-exec", type: "command_execution", command: "bun --version" } }),
        JSON.stringify({ type: "item.completed", item: { id: "tool-exec", type: "command_execution", aggregated_output: "fixture result", exit_code: 0 } }),
        JSON.stringify({ type: "item.completed", item: { id: "tool-file", type: "file_change", changes: [
          { path: "notes.md", kind: "update", oldText: "old notes\n", newText: "new notes\n" },
        ] } }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: body } }),
        JSON.stringify({ type: "turn.completed" }),
      ]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    try {
      const store = sync?.store ?? await asynchronous!.store;
      const web = sync?.machineWeb ?? await asynchronous!.machineWeb;
      await store.saveHarnessProfile({ role: "foreman", runtime: "codex", model: "fixture",
        mode: "resident", baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const createMachine = async (name: string) => {
        const system = await store.createBusinessSystem({ name });
        return await web.development.execute("machine.dev.create", { name, systemId: system.id },
          { role: "foreman", id: "fixture-foreman", businessSystemId: system.id }) as MachineDevelopmentRecord;
      };
      machine = await createMachine("Gateway fixture");
      other = await createMachine("Unrelated fixture");
      for (const metadata of [{ foreman_mode: "plan" }, {}, { business_system_id: machine.businessSystemId }]) {
        const { envelope } = await store.enqueueForemanTalk({ role: "user", body: "Inspect Web Machine gateway mappings", metadata });
        if (sync) await sync.foreman.dispatch(envelope.id);
        else {
          await asynchronous!.recoverQueuedWork();
          for (let attempt = 0; attempt < 150 && (await store.getForemanMessage(envelope.id))?.status !== "done"; attempt++) {
            await new Promise((done) => setTimeout(done, 20));
          }
        }
        expect(await store.getForemanMessage(envelope.id)).toMatchObject({ status: "done" });
        const request = new Request("http://localhost/api/web/foreman/timeline?inboxId=" + envelope.id);
        const response = await (sync ?? asynchronous)!.fetch(request);
        expect(response.status).toBe(200);
        const timeline = await response.json() as { items: { data: Record<string, unknown> }[] };
        const receipt = timeline.items.find(item => item.data.op === "machine.gateway.settings.configure")?.data;
        expect(receipt).toMatchObject({
          detail: { input: { sharedPort: metadata.business_system_id ? null : sharedPort } },
        });
        expect(Date.parse(String(receipt!.completedAt))).toBeGreaterThanOrEqual(Date.parse(String(receipt!.startedAt)));
        const command = timeline.items.filter(item => item.data.toolCallId === "tool-exec");
        expect(command.map(item => item.data.detail)).toEqual([
          { command: "bun --version" }, { output: "fixture result", exitCode: 0 },
        ]);
        expect(timeline.items.find(item => item.data.toolCallId === "tool-file")?.data.detail).toEqual({
          files: [{ path: "notes.md", change: "update", diff: "@@ -1,1 +1,1 @@\n-old notes\n+new notes" }],
        });
      }
      const [planning, execution, scoped] = replies;
      expect(planning[0]).toMatchObject({ ok: true, result: { sharedPort: null } });
      expect(planning[1]).toMatchObject({ result: { items: [{ available: false }] } });
      expect(planning[2]).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
      expect(execution[1]).toMatchObject({ result: { items: [{
        available: true, parameters: { required: ["sharedPort"] }, readBack: ["result", "machine.gateway.settings.get"],
      }] } });
      expect(execution[2]).toMatchObject({ ok: true, result: { sharedPort } });
      expect(execution[4]).toMatchObject({ ok: true, result: { state: { approval: { scope: { path: "/foreman-gateway-fixture", port: appPort } } } } });
      expect(scoped[0]).toMatchObject({ ok: true, result: { sharedPort, items: [{ machineId: machine.machineId,
        mappingAddresses: { path: [`http://127.0.0.1:${sharedPort}/foreman-gateway-fixture/`], port: [`http://127.0.0.1:${appPort}/`] } }] } });
      expect(scoped[1]).toMatchObject({ result: { items: [{ available: false }] } });
      expect(scoped[2]).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
      expect(scoped[3]).toMatchObject({ ok: false, error: { code: "MACHINE_DEVELOPMENT_FORBIDDEN" } });
      expect((await store.getPlatformRecord("machine_web_gateway"))?.value).toEqual({ sharedPort });
    } finally {
      await sync?.shutdown();
      await asynchronous?.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  test(`${mode} Foreman learns from ordinary work without marking a business change`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-experience-"));
    const entry = { key: "verify-startup", appliesWhen: "A service configuration changed", guidance: "Check startup and read back the effective configuration." };
    const responses: MailboxReply[][] = [];
    const spawn: OfficialSpawn = async (argv, options) => {
      expect(argv.at(-1)).toContain("主动以 foreman.experience.save 保存");
      const ask = (index: number, op: string, args: Record<string, unknown> = {}) => askMailbox(options.foremanMailbox!, index, op, args);
      const replies = [await ask(1, "foreman.experience.list")];
      if (!responses.length) {
        replies.push(
          await ask(2, "management.capabilities", { prefix: "foreman.experience" }),
          await ask(3, "foreman.experience.save", { ...entry, guidance: "password=do-not-save" }),
          await ask(4, "foreman.experience.save", entry),
          await ask(5, "foreman.experience.save", entry),
        );
      }
      responses.push(replies);
      return fakeProcess([JSON.stringify({ type: "result", result: "Reviewed" })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    try {
      const store = sync?.store ?? await asynchronous!.store;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture",
        mode: "resident", baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const system = await store.createBusinessSystem({ name: "Report production" });
      const other = await store.createBusinessSystem({ name: "Content production" });
      for (const systemId of [system.id, system.id, other.id]) {
        const { envelope } = await store.enqueueForemanTalk({ body: "Check the service configuration", metadata: { business_system_id: systemId } });
        if (sync) await sync.foreman.dispatch(envelope.id);
        else {
          await asynchronous!.recoverQueuedWork();
          for (let attempt = 0; attempt < 100 && (await store.getForemanMessage(envelope.id))?.status !== "done"; attempt++) {
            await new Promise((done) => setTimeout(done, 20));
          }
        }
        expect(await store.getForemanMessage(envelope.id)).toMatchObject({ status: "done", businessStatus: "no_change" });
      }
      expect(responses).toMatchObject([
        [{ ok: true, result: { entries: [] } },
          { ok: true, result: { items: [{ op: "foreman.experience.list", available: true }, { op: "foreman.experience.save", available: true }] } },
          { ok: false, error: { code: "FOREMAN_EXPERIENCE_SECRET" } },
          { ok: true, result: { key: entry.key, saved: true } },
          { ok: true, result: { key: entry.key, saved: false } }],
        [{ ok: true, result: { entries: [entry] } }],
        [{ ok: true, result: { entries: [] } }],
      ]);
      const { envelope } = await store.enqueueForemanTalk({ body: "Prepare a service plan", metadata: { business_system_id: system.id } });
      const claimToken = randomUUID();
      expect(await store.claimForemanMessage(envelope.id, claimToken)).toBeTruthy();
      const experience = new ForemanExperience(store.db, { systemId: system.id }, { inboxId: envelope.id, claimToken }, () => new Date().toISOString(), value => value);
      const planMailbox = openForemanMailbox({ inboxId: envelope.id, systems: new Set([system.id]), projectSystem: () => undefined, experience,
        canWrite: () => false }, async () => { throw new Error("Experience should use the current work scope"); });
      try {
        expect(await askMailbox(planMailbox.root, 3, "management.capabilities", { prefix: "foreman.experience" })).toMatchObject({
          ok: true, result: { items: [{ op: "foreman.experience.list", available: true }, { op: "foreman.experience.save", available: false }] },
        });
        expect(await askMailbox(planMailbox.root, 1, "foreman.experience.list", { key: entry.key })).toMatchObject({ ok: true, result: { entries: [entry] } });
        expect(await askMailbox(planMailbox.root, 2, "foreman.experience.save", entry)).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
        await store.completeForemanMessage(envelope.id, claimToken);
        await expect(experience.save({ ...entry, key: "stale" })).rejects.toMatchObject({ code: "FOREMAN_CLAIM_LOST" });
      } finally {
        await planMailbox.stop();
        planMailbox.remove();
      }
    } finally {
      await sync?.shutdown();
      await asynchronous?.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  test(`${mode} Foreman corrects form inputs and launches a linked fault verification`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-verification-form-"));
    let systemId: string;
    let verificationFor: { runId: string; unitRunId: string; attempt: number };
    const replies: MailboxReply[] = [];
    const spawn: OfficialSpawn = async (argv, options) => {
      if (!options.foremanMailbox) return fakeProcess([
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Operator fixture" } }),
        JSON.stringify({ type: "turn.completed" }),
      ]);
      expect(argv.at(-1)).toContain("你是本工厂厂长");
      expect(argv.at(-1)).toContain("按真实回执检查运行");
      expect(argv.at(-1)).toContain("需要人或外部依赖时登记请求");
      expect(argv.at(-1)).toContain("failure-visible-at-dispatch");
      expect(argv.at(-1)).not.toContain("ignore-other-attempt");
      const ask = (index: number, op: string, args: Record<string, unknown>) => askMailbox(options.foremanMailbox!, index, op, { systemId, ...args });
      const args = { mode: "debug", verificationFor };
      replies.push(await ask(1, "business.run.parameters", {}));
      replies.push(await ask(2, "business.run", { ...args, inputs: { due: "2026-12-07" } }));
      replies.push(await ask(3, "business.run", { ...args, parameters: { due: "2026-02-30" } }));
      replies.push(await ask(4, "business.run", { ...args, verificationFor: { ...verificationFor, attempt: 2 }, parameters: { due: "2026-12-07" } }));
      replies.push(await ask(5, "business.run", { ...args, parameters: { due: "2026-12-07", preview: false } }));
      return fakeProcess([JSON.stringify({ type: "result", result: "Verification queued" })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    try {
      const store = sync?.store ?? await asynchronous!.store;
      systemId = (await store.createBusinessSystem({ name: "Report production" })).id;
      const operator = await store.createBusinessUnit({ id: "report-operator", businessSystemId: systemId, kind: "operator", name: "Reporter",
        harnessRuntime: "codex", status: "ready", metadata: {} });
      await store.updateBusinessSystemMetadata(systemId, { graph: {
        nodes: [{ id: operator.id, type: "operator" }], edges: [],
        inputSchema: { required: ["due"], properties: { due: { type: "string", format: "date" }, preview: { type: "boolean" } } },
      } });
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "resident", baseUrl: "",
        image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      await store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "fixture", mode: "session", baseUrl: "",
        image: "registry.example/operator@sha256:" + "a".repeat(64) });
      const original = sync ? sync.store.createBusinessRun(systemId)! : await (await asynchronous!.store).createBusinessRun({ businessSystemId: systemId });
      const [attempt] = await store.listUnitRuns(original.id);
      verificationFor = { runId: original.id, unitRunId: attempt.id, attempt: attempt.attempt };
      await store.appendEvent("operator.session.text.delta", { ...verificationFor, text: "failure-visible-at-dispatch" });
      await store.appendEvent("operator.session.text.delta", { ...verificationFor, attempt: 2, text: "ignore-other-attempt" });
      const failure = "official-harness-produced-no-record";
      let inboxId: string;
      if (sync) {
        sync.store.blockOperatorBinding(attempt, operator, { reason: failure });
        inboxId = sync.store.pendingUnitFaultInbox(attempt.id, attempt.attempt)!;
        await sync.foreman.dispatch(inboxId);
      } else {
        const asyncStore = await asynchronous!.store;
        await asyncStore.completeUnitRun(attempt.id, "failed", [], failure, undefined, [], attempt.attempt);
        inboxId = (await asyncStore.operatorFaultInbox(attempt.id, attempt.attempt))!;
        await asynchronous!.recoverQueuedWork();
        for (let retry = 0; retry < 100 && (await store.getForemanMessage(inboxId))?.status !== "done"; retry++) {
          await new Promise((done) => setTimeout(done, 20));
        }
      }
      expect(replies).toMatchObject([
        { ok: true, result: { parameters: [{ key: "due", type: "date", required: true }, { key: "preview", type: "boolean", required: false }] } },
        { ok: false, error: { code: "BUSINESS_RUN_INPUTS_INVALID", detail: { field: "inputs" } } },
        { ok: false, error: { code: "BUSINESS_RUN_PARAMETERS_INVALID", detail: { field: "due" } } },
        { ok: false, error: { code: "OPERATOR_FAULT_VERIFICATION_UNAVAILABLE" } },
        { ok: true },
      ]);
      const verified = (replies[4].result as { id: string }).id;
      expect(typeof verified).toBe("string");
      expect((await store.listBusinessRuns(systemId)).map(({ id }) => id).sort()).toEqual([original.id, verified].sort());
      expect(await store.listUnitRuns(verified)).toMatchObject([{ inputs: ["due=2026-12-07", "preview=false"] }]);
      expect(await store.db.query("SELECT fault_unit_run_id,fault_attempt FROM operator_fault_verifications WHERE run_id=?").get(verified))
        .toMatchObject({ fault_unit_run_id: attempt.id, fault_attempt: attempt.attempt });
    } finally {
      await (sync ?? asynchronous)!.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Foreman switches to a verified candidate and retains its active profile on failure`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-self-switch-"));
    const replies: MailboxReply[] = [];
    const candidateModels: string[] = [];
    const spawn: OfficialSpawn = async (argv, options) => {
      if (!options.foremanMailbox) {
        const model = argv[argv.indexOf("--model") + 1];
        candidateModels.push(model);
        const text = model === "verified-candidate" ? "MAO-OK" : "invalid verification response";
        expect(options.projectSources).toBeUndefined();
        return fakeProcess([
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }),
          JSON.stringify({ type: "turn.completed" }),
        ]);
      }
      const configure = (index: number, model: string) => askMailbox(options.foremanMailbox!, index, "platform.harness.configure",
        { role: "foreman", runtime: "codex", model, executionMode: "native_host" });
      replies.push(await configure(1, "rejected-candidate"), await configure(2, "verified-candidate"));
      return fakeProcess([JSON.stringify({ type: "result", result: "Candidate evaluated" })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn }) : undefined;
    try {
      const store = sync?.store ?? await asynchronous!.store;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "existing",
        mode: "resident", baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const { envelope } = await store.enqueueForemanTalk({ body: "Verify your replacement before switching" });
      if (sync) await sync.foreman.dispatch(envelope.id);
      else {
        await asynchronous!.recoverQueuedWork();
        for (let attempt = 0; attempt < 100 && (await store.getForemanMessage(envelope.id))?.status !== "done"; attempt++) {
          await new Promise((done) => setTimeout(done, 20));
        }
      }
      expect(candidateModels).toEqual(["rejected-candidate", "verified-candidate"]);
      expect(replies.map(({ ok }) => ok)).toEqual([false, true]);
      expect((await store.listHarnessProfiles()).find(({ role }) => role === "foreman")).toMatchObject({
        runtime: "codex", model: "verified-candidate", verification: { state: "verified" },
      });
    } finally {
      await sync?.shutdown();
      await asynchronous?.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Foreman can create and run a developer Operator without project access`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-developer-"));
    let systemId: string;
    let created: MailboxReply | undefined;
    let developerTurns = 0;
    const spawn: OfficialSpawn = async (argv, options) => {
      if (options.foremanMailbox) {
        created = await askMailbox(options.foremanMailbox, 1, "business.operator.create", {
          systemId, name: "Board developer", requirements: "Review shared experience", harness: "claude-code", model: "fixture",
        });
        return fakeProcess([JSON.stringify({ type: "result", result: "Developer created" })]);
      }
      developerTurns++;
      expect(options.projectSources).toBeUndefined();
      expect(options.env).not.toHaveProperty("PRIVATE_PROJECT_KEY");
      expect(argv.join(" ")).toContain("Review shared experience");
      expect(argv.join(" ")).toContain('"projectSources":[]');
      expect(argv.join(" ")).not.toContain("unrelated.invalid");
      return fakeProcess([JSON.stringify({ type: "result", result: "Verified the board entries" })]);
    };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn }, operator: { spawn } }) : undefined;
    const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, ensureRuntime: async () => {}, spawn }) : undefined;
    try {
      const store = sync?.store ?? await asynchronous!.store;
      systemId = (await store.createBusinessSystem({ name: "Developer scope" })).id;
      const project = sync
        ? sync.store.createIntake({ name: "Other project", business_system_id: systemId, repo_url: "https://unrelated.invalid/repo" })
        : await (await asynchronous!.store).createIntake({ name: "Other project", businessSystemId: systemId, repoUrl: "https://unrelated.invalid/repo" });
      await store.createSecretRequest({ projectId: project.id, name: "PRIVATE_PROJECT_KEY", vaultRef: "vault://secret/private", status: "available", metadata: {} });
      for (const role of ["foreman", "operator"]) {
        await store.saveHarnessProfile({ runtime: "claude-code", role, baseUrl: "", model: "fixture", mode: "session", image: "registry.example/fixture@sha256:" + "a".repeat(64) });
      }
      const { envelope } = await store.enqueueForemanTalk({ body: "Create an independent developer", metadata: { business_system_id: systemId } });
      if (sync) await sync.foreman.dispatch(envelope.id);
      else {
        await asynchronous!.recoverQueuedWork();
        for (let attempt = 0; attempt < 100 && (await store.getForemanMessage(envelope.id))?.status !== "done"; attempt++) {
          await new Promise((done) => setTimeout(done, 20));
        }
      }
      expect(created?.ok).toBe(true);
      const unitId = (created!.result as { unitId: string }).unitId;
      expect(typeof unitId).toBe("string");
      const unit = (await store.getBusinessUnit(unitId))!;
      expect(unit.projectId).toBeUndefined();
      expect(unit).toMatchObject({ metadata: { operator_role: "developer", requirements: "Review shared experience" } });
      await store.updateBusinessSystemMetadata(systemId, { graph: { nodes: [{ id: unit.id, type: "operator" }], edges: [] } });
      const run = sync ? sync.store.createBusinessRun(systemId, "test")! : await (await asynchronous!.store).createBusinessRun({ businessSystemId: systemId, dispatch: true });
      const [attempt] = await store.listUnitRuns(run.id);
      if (sync) await sync.operator.dispatch(run.id, attempt.id);
      else {
        await asynchronous!.recoverQueuedWork();
        for (let retry = 0; retry < 100 && (await store.getBusinessRun(run.id))?.status !== "completed"; retry++) {
          await new Promise((done) => setTimeout(done, 20));
        }
      }
      expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
      expect(await store.listUnitRuns(run.id)).toMatchObject([{ unitId, status: "completed", outputs: [] }]);
      expect(developerTurns).toBe(1);
    } finally {
      await (sync ?? asynchronous)!.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("returns a scoped async mailbox decision in the Operator's next execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-permission-response-"));
  let systemId: string;
  let runId: string;
  let unitRunId: string;
  let rejected: MailboxReply | undefined;
  let accepted: MailboxReply | undefined;
  let operatorTurns = 0;
  let resumedPrompt = "";
  const app = createAsyncApp({
    root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    spawn: async (argv, options) => {
      if (options.foremanMailbox) {
        const readback = await askMailbox(options.foremanMailbox, 1, "business.run.show", { systemId, runId, unitRunId });
        const run = readback.result as { units: Array<{ wait?: { actions?: Array<{ signalId?: string }> } }> };
        const signalId = run.units[0].wait?.actions?.[0]?.signalId;
        const args = { systemId, runId, unitRunId, signalId, decision: "revise", reason: "Writable root is too broad.", nextStep: "Request access to the cache directory only." };
        rejected = await askMailbox(options.foremanMailbox, 2, "business.permission.respond", { ...args, signalId: "unrelated-signal" });
        accepted = await askMailbox(options.foremanMailbox, 3, "business.permission.respond", args);
        return fakeProcess([JSON.stringify({ type: "result", result: "Returned the permission request." })]);
      }
      operatorTurns++;
      if (operatorTurns === 1) return fakeProcess([JSON.stringify({
        type: "mao.operator_signal", kind: "permission_request", severity: "blocking",
        summary: "Please give the container a writable root", permission_request: { readOnly: false },
      })]);
      resumedPrompt = argv.join(" ");
      return fakeProcess([JSON.stringify({ type: "result", result: "Done" })]);
    },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Permission response" });
    systemId = system.id;
    const project = await store.createProject({ name: "Project", businessSystemId: systemId });
    await store.createBusinessUnit({ id: "reporter", businessSystemId: systemId, projectId: project.id, kind: "operator", name: "Reporter", status: "ready", metadata: {} });
    for (const role of ["foreman", "operator"]) {
      await store.saveHarnessProfile({ role, runtime: "claude-code", model: "fixture", image: "registry.example/fixture@sha256:" + "a".repeat(64) });
    }
    const run = await store.createBusinessRun({ businessSystemId: systemId, dispatch: true });
    runId = run.id;
    [unitRunId] = (await store.listUnitRuns(runId)).map(({ id }) => id);
    await app.recoverQueuedWork();
    for (let attempt = 0; attempt < 150 && (!accepted || (await store.getBusinessRun(runId))?.status !== "completed"); attempt++) {
      await new Promise((done) => setTimeout(done, 20));
    }
    expect(rejected).toMatchObject({ ok: false, error: { code: "FOREMAN_OPERATION_INVALID" } });
    expect(accepted).toMatchObject({ ok: true, result: { runId, unitRunId, resumed: true } });
    expect(operatorTurns).toBe(2);
    expect(resumedPrompt).toContain("Writable root is too broad.");
    expect(resumedPrompt).toContain("Request access to the cache directory only.");
    expect((await store.getBusinessRun(runId))?.status).toBe("completed");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} project Foreman permission grants use the requesting work unit`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-permission-scope-"));
    let systemId: string;
    let owner: { unitId: string; unitRunId: string; signalId: string };
    let sibling: { unitId: string; unitRunId: string };
    let requestReplies: MailboxReply[] | undefined;
    let projectReplies: MailboxReply[] | undefined;
    const spawn: import("../src/harness").OfficialSpawn = async (argv, options) => {
      if (!options.foremanMailbox) throw new Error("Expected a Foreman mailbox");
      const command = (index: number, args: Record<string, unknown>) => askMailbox(
        options.foremanMailbox!, index, "business.permission.grant", { systemId, grant: { network: "bridge" }, scope: "future", ...args },
      );
      if (!argv.join(" ").includes("Review network permissions for this project")) {
        requestReplies = [
          await command(1, { targetId: sibling.unitId }),
          await command(2, { signalId: "unrelated-signal" }),
          await command(3, { unitRunId: sibling.unitRunId }),
          await command(4, {}),
        ];
      } else {
        projectReplies = [
          await command(1, { targetId: sibling.unitId, unitRunId: sibling.unitRunId }),
          await command(2, { targetId: owner.unitId, unitRunId: sibling.unitRunId }),
          await command(3, { targetId: owner.unitId, unitRunId: owner.unitRunId, signalId: "unrelated-signal" }),
          await command(4, { targetId: owner.unitId, unitRunId: owner.unitRunId, signalId: owner.signalId }),
        ];
      }
      return fakeProcess([JSON.stringify({ type: "result", text: "Finished" })]);
    };
    const runtime = { health: async () => ({ available: true as const, platform: "linux", executable: "fixture", machine: null, rootless: null }) };
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false, runtime, foreman: { spawn } }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, ensureRuntime: async () => {}, spawn }) : undefined;
    try {
      const store = sync?.store ?? await async!.store;
      systemId = (await store.createBusinessSystem({ name: "Permission scope" })).id;
      const projects = sync ? [sync.store.createIntake({ name: "Owned project", business_system_id: systemId }), sync.store.createIntake({ name: "Sibling project", business_system_id: systemId })]
        : await Promise.all(["Owned project", "Sibling project"].map((name) => async!.store.then((store) => store.createProject({ name, businessSystemId: systemId }))));
      const image = "registry.example/fixture@sha256:" + "a".repeat(64);
      for (const role of ["foreman", "operator"]) {
        await store.saveHarnessProfile({ runtime: "claude-code", role, baseUrl: "", model: "fixture", mode: "session", image });
      }
      for (const project of projects) {
        const unitId = project.id + ":operator";
        if (!await store.getBusinessUnit(unitId)) {
          await store.createBusinessUnit({ id: unitId, name: project.name, businessSystemId: systemId, projectId: project.id, kind: "operator", status: "ready", metadata: {} });
        }
      }
      const run = sync ? sync.store.createBusinessRun(systemId, "test")! : await (await async!.store).createBusinessRun({ businessSystemId: systemId, dispatch: false });
      const units = await store.listUnitRuns(run.id);
      const workUnit = (projectId: string) => units.find(({ unitId }) => unitId === projectId + ":operator")!;
      const ownUnit = workUnit(projects[0].id);
      const siblingUnit = workUnit(projects[1].id);
      sibling = { unitId: siblingUnit.unitId, unitRunId: siblingUnit.id };
      const input = { runId: run.id, unitRunId: ownUnit.id, unitId: ownUnit.unitId, businessSystemId: systemId, projectId: projects[0].id,
        kind: "permission_request" as const, severity: "blocking" as const, source: "script" as const, summary: "Current Operator requests network",
        permissionRequest: { network: "bridge" as const }, refs: [], requiresAction: true, dedupeKey: ownUnit.id };
      const { signal, envelope } = sync ? sync.store.enqueueOperatorSignal(input) : await (await async!.store).recordOperatorSignalAndWake(input);
      owner = { unitId: ownUnit.unitId, unitRunId: ownUnit.id, signalId: String(signal.id) };
      const dispatch = async (inboxId: string) => {
        if (sync) await sync.foreman.dispatch(inboxId);
        else {
          await async!.recoverQueuedWork();
          for (let attempt = 0; attempt < 100 && (await store.getForemanMessage(inboxId))?.status !== "done"; attempt++) {
            await new Promise((done) => setTimeout(done, 20));
          }
        }
        expect(await store.getForemanMessage(inboxId)).toMatchObject({ status: "done" });
      };
      await dispatch(envelope!.id);
      const denied = { ok: false, error: { code: "FOREMAN_OPERATION_INVALID" } };
      expect(requestReplies).toMatchObject([denied, denied, denied, { ok: true, result: { signalId: owner.signalId, unitRunId: owner.unitRunId } }]);
      const generic = await store.enqueueForemanTalk({ body: "Review network permissions for this project", metadata: { project_id: projects[0].id, business_system_id: systemId } });
      await dispatch(generic.envelope.id);
      expect(projectReplies).toMatchObject([{ ok: false }, { ok: false }, { ok: false }, { ok: true, result: { signalId: owner.signalId, unitRunId: owner.unitRunId } }]);
      const grants = await store.db.query<{ target_id: string }>("SELECT target_id FROM runtime_permission_grants").all();
      expect(grants).toEqual([{ target_id: owner.unitId }]);
    } finally {
      await (sync ?? async)!.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Foreman script reads and writes respect the turn's project scope`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-script-scope-"));
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = (sync ?? async)!;
    const mailboxes: ReturnType<typeof openForemanMailbox>[] = [];
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Script scope" });
      const projects = sync
        ? [sync.store.createIntake({ name: "Current", business_system_id: system.id }), sync.store.createIntake({ name: "Sibling", business_system_id: system.id })]
        : await Promise.all(["Current", "Sibling"].map((name) => async!.store.then((store) => store.createProject({ name, businessSystemId: system.id }))));
      const [ownUnit, siblingUnit] = projects.map(({ id }) => id + ":operator");
      for (const project of projects) {
        const unitId = project.id + ":operator";
        if (!await store.getBusinessUnit(unitId)) {
          await store.createBusinessUnit({ id: unitId, businessSystemId: system.id, projectId: project.id,
            name: project.name, kind: "operator", status: "ready", metadata: {} });
        }
      }
      for (const projectId of [projects[0].id, undefined]) {
        const mailbox = openForemanMailbox({
          inboxId: projectId ?? "factory", systems: new Set([system.id]), projectId,
          projectSystem: (id) => projects.some((project) => project.id === id) ? system.id : undefined,
        }, async (request) => app.fetch(request));
        mailboxes.push(mailbox);
      }
      const [projectMailbox, factoryMailbox] = mailboxes.map((mailbox) => mailbox!.root);
      const ownSource = "console.log('current')";
      const siblingSource = "console.log('sibling')";
      expect(await askMailbox(factoryMailbox, 1, "business.script.update", { systemId: system.id, unitId: siblingUnit, source: siblingSource })).toMatchObject({ ok: true });
      expect(await askMailbox(projectMailbox, 1, "business.script.update", { systemId: system.id, unitId: ownUnit, source: ownSource })).toMatchObject({ ok: true });
      expect(await askMailbox(projectMailbox, 2, "business.script.get", { systemId: system.id, unitId: ownUnit })).toMatchObject({ ok: true, result: { source: ownSource } });
      expect(await askMailbox(projectMailbox, 3, "business.script.get", { systemId: system.id, unitId: siblingUnit })).toMatchObject({ ok: false, result: null });
      expect(await askMailbox(projectMailbox, 4, "business.script.update", { systemId: system.id, unitId: siblingUnit, source: ownSource })).toMatchObject({ ok: false });
      expect(await askMailbox(factoryMailbox, 2, "business.script.get", { systemId: system.id, unitId: siblingUnit })).toMatchObject({ ok: true, result: { source: siblingSource } });
    } finally {
      for (const mailbox of mailboxes) {
        await mailbox?.stop();
        mailbox?.remove();
      }
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`${mode} Foreman mailbox covers both factory link endpoints and all systems started by a run`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-factory-links-"));
    const app = mode === "sync"
      ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: { operator: () => {} } });
    const mailboxes: Array<NonNullable<ReturnType<typeof openForemanMailbox>>> = [];
    try {
      const store = await app.store;
      const first = await store.createBusinessSystem({ name: "First" });
      const second = await store.createBusinessSystem({ name: "Second" });
      const third = await store.createBusinessSystem({ name: "Third" });
      const open = (systems: string[], projectId?: string) => {
        const mailbox = openForemanMailbox({
          inboxId: randomUUID(), systems: new Set(systems), projectId,
          projectSystem: () => first.id,
        }, async (request) => app.fetch(request));
        if (!mailbox) throw new Error("Unable to open test mailbox");
        mailboxes.push(mailbox);
        return mailbox.root;
      };
      const limited = open([first.id, second.id]);
      const factory = open([first.id, second.id, third.id]);
      const project = open([first.id, second.id, third.id], "project");
      const ab = { sourceSystemId: first.id, targetSystemId: second.id };
      const bc = { sourceSystemId: second.id, targetSystemId: third.id };
      expect(await askMailbox(factory, 1, "factory.link.connect", ab)).toMatchObject({ ok: true, result: { ...ab, changed: true } });
      expect(await askMailbox(limited, 1, "factory.link.connect", bc)).toMatchObject({ ok: false, error: { code: "FOREMAN_OPERATION_INVALID" } });
      expect(await askMailbox(project, 1, "factory.link.disconnect", ab)).toMatchObject({ ok: false, error: { code: "FOREMAN_OPERATION_INVALID" } });
      expect(await askMailbox(factory, 2, "factory.link.connect", bc)).toMatchObject({ ok: true });
      expect(await askMailbox(limited, 2, "factory.links", {})).toMatchObject({ ok: true, result: { systems: [{ id: first.id }, { id: second.id }], links: [ab] } });
      expect(await askMailbox(limited, 3, "business.run", { systemId: first.id, mode: "start" })).toMatchObject({ ok: false, error: { code: "FOREMAN_OPERATION_FAILED" } });
      expect(await askMailbox(project, 2, "business.run", { systemId: first.id, mode: "start" })).toMatchObject({ ok: false });
      expect(await askMailbox(project, 3, "business.run", { systemId: second.id, mode: "debug" })).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
      expect(await askMailbox(project, 4, "business.run.parameters", { systemId: second.id })).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
      expect(await store.listBusinessRuns(first.id)).toEqual([]);
      expect(await askMailbox(factory, 3, "factory.link.disconnect", bc)).toMatchObject({ ok: true, result: { ...bc, changed: true } });
      expect(await store.listFactoryLinks()).toEqual([ab]);
    } finally {
      for (const mailbox of mailboxes) {
        await mailbox.stop();
        mailbox.remove();
      }
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("a project fault permits only read access to the operator identified by the current fault", async () => {
  const storageRoot = mkdtempSync(join(tmpdir(), "mao-fault-skills-"));
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot, dispatchWork: false });
  const system = app.store.createBusinessSystem({ name: "Fault skill" });
  const project = app.store.createIntake({ name: "Owned", business_system_id: system.id });
  const sibling = app.store.createIntake({ name: "Sibling", business_system_id: system.id });
  const unitId = project.id + ":operator";
  const requests: string[] = [];
  let owns = true;
  const open = (faultOperatorId?: string) => openForemanMailbox({ inboxId: randomUUID(), systems: new Set([system.id]),
    projectId: project.id, projectSystem: id => app.store.getProject(id)?.businessSystemId,
    faultOperatorId, handlingRunFault: true, ownsClaim: () => owns,
  }, async request => {
    requests.push(request.method + " " + new URL(request.url).searchParams.get("unit_id"));
    return app.fetch(request);
  });
  const active = open(unitId);
  const stale = open();
  const wrongProject = open(sibling.id + ":operator");
  const args = { systemId: system.id, unitId };
  try {
    const run = app.store.createBusinessRun(system.id)!;
    const unit = app.store.listUnitRuns(run.id).find(unit => unit.unitId === unitId)!;
    const skills = new OperatorSkills(app.store.db, app.storage.blob, () => app.store.timestamp());
    const saved = await skills.mailbox({ businessSystemId: system.id, unitId, runId: run.id, unitRunId: unit.id, attempt: unit.attempt },
      "operator.skill.save", { key: "collect", summary: "Collect results", applicability: "Topic search",
        files: [{ path: "main.ts", content: "export const limit = 12" }] }, async () => {}, value => value) as { versionId: string };
    const read = { ...args, versionId: saved.versionId, path: "main.ts" };
    expect(await askMailbox(active.root, 1, "business.operator.skill.list", args)).toMatchObject({ ok: true });
    expect(await askMailbox(active.root, 2, "business.operator.skill.read", read)).toMatchObject({ ok: true, result: { content: "export const limit = 12" } });
    expect(await askMailbox(active.root, 3, "business.operator.skill.read", { ...read, unitId: sibling.id + ":operator" })).toMatchObject({ ok: false });
    expect(await askMailbox(active.root, 4, "business.operator.skill.publish", { ...read, targetSystemId: system.id })).toMatchObject({ ok: false });
    expect(await askMailbox(active.root, 5, "business.operator.skill.list", { systemId: system.id })).toMatchObject({ ok: false });
    expect(await askMailbox(stale.root, 1, "business.operator.skill.list", args)).toMatchObject({ ok: false });
    expect(requests).toEqual(["GET " + unitId, "GET " + unitId]);
    expect(await askMailbox(wrongProject.root, 1, "business.operator.skill.list", { ...args, unitId: sibling.id + ":operator" })).toMatchObject({ ok: false });
    owns = false;
    expect(await askMailbox(active.root, 6, "business.operator.skill.list", args)).toMatchObject({ ok: false });
    expect(requests).toHaveLength(3);
  } finally {
    for (const mailbox of [active, stale, wrongProject]) { await mailbox.stop(); mailbox.remove(); }
    await app.shutdown();
    rmSync(storageRoot, { recursive: true, force: true });
  }
});

test("scoped Foreman mailbox diagnoses and requeues the exact historical Machine request", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  const store = app.store;
  const system = store.createBusinessSystem({ name: "Recovery" });
  const otherSystem = store.createBusinessSystem({ name: "Unrelated" });
  const project = store.createIntake({ name: "Owned", business_system_id: system.id, skip_default_units: true });
  const sibling = store.createIntake({ name: "Sibling", business_system_id: system.id, skip_default_units: true });
  for (const item of [project, sibling]) {
    store.createBusinessUnit({ id: item.id + ":machine", projectId: item.id, businessSystemId: system.id, name: item.name, kind: "machine", status: "ready", metadata: {} });
  }
  const run = store.createBusinessRun(system.id)!;
  const units = store.listUnitRuns(run.id);
  const waitForSource = (projectId: string) => {
    const unit = units.find(({ unitId }) => unitId === projectId + ":machine")!;
    store.completeUnitRun(unit.id, "waiting_resources", [], "waiting-foreman-action");
    const { envelope, signal } = store.enqueueOperatorSignal({
      runId: run.id, unitRunId: unit.id, unitId: unit.unitId, businessSystemId: system.id, projectId,
      kind: "resource_request", severity: "blocking", source: "platform", summary: "Prepare the project source",
      requiredResource: "project-source", requestedAction: "prepare-project-source", refs: [], requiresAction: true, dedupeKey: unit.id,
    });
    store.claimForemanMessage(envelope.id);
    store.failForemanMessage(envelope.id, { sessionId: "session", harness: "codex", reason: "Source preparation interrupted" });
    return { unit, envelope, actionId: "action:" + signal.id };
  };
  const owned = waitForSource(project.id);
  const hidden = waitForSource(sibling.id);
  const mailbox = openForemanMailbox({ inboxId: "diagnosis", systems: new Set([system.id, otherSystem.id]), projectId: project.id,
    projectSystem: (projectId) => store.getProject(projectId)?.businessSystemId,
  }, async (request) => app.fetch(request));
  try {
    const args = { systemId: system.id, runId: run.id, unitRunId: owned.unit.id, actionId: owned.actionId };
    const listing = await askMailbox(mailbox.root, 1, "business.runs", { systemId: system.id });
    expect(listing).toMatchObject({ ok: true, result: [{ id: run.id, units: [{ id: owned.unit.id }] }] });
    const diagnosis = await askMailbox(mailbox.root, 2, "business.run.show", { systemId: system.id, runId: run.id });
    expect(diagnosis).toMatchObject({ ok: true, result: { id: run.id, units: [{ id: owned.unit.id, wait: {
      code: "waiting-foreman-action", actions: [{ id: owned.actionId, resource: "project-source", foremanStatus: "failed", receipt: { outcome: "failed" } }],
    } }] } });
    expect(mailbox.operationCount).toBe(0);
    expect(await askMailbox(mailbox.root, 3, "business.run.show", { systemId: otherSystem.id, runId: run.id })).toMatchObject({ ok: false });
    expect(await askMailbox(mailbox.root, 8, "business.run.show", { ...args, unitRunId: hidden.unit.id })).toMatchObject({ ok: false });
    expect(await askMailbox(mailbox.root, 9, "business.run.show", { ...args })).toMatchObject({ ok: true, result: { units: [{ id: owned.unit.id }] } });
    expect(await askMailbox(mailbox.root, 4, "business.action.retry", { ...args, unitRunId: hidden.unit.id, actionId: hidden.actionId })).toMatchObject({ ok: false });
    expect(await askMailbox(mailbox.root, 5, "business.action.retry", { ...args, actionId: hidden.actionId })).toMatchObject({ ok: false, error: { code: "FOREMAN_ACTION_NOT_RETRYABLE" } });
    const receipt = store.getActionReceipt(owned.actionId);
    expect(receipt?.outcome).toBe("failed");
    expect(store.db.query<{ waiting_foreman_id: string | null }>("SELECT waiting_foreman_id FROM unit_runs WHERE id=?").get(owned.unit.id)?.waiting_foreman_id).toBeNull();
    expect(await askMailbox(mailbox.root, 6, "business.action.retry", args)).toMatchObject({ ok: true, result: { inboxId: owned.envelope.id, status: "queued" } });
    expect(await askMailbox(mailbox.root, 7, "business.action.retry", args)).toMatchObject({ ok: true, result: { inboxId: owned.envelope.id, status: "queued" } });
    expect(store.db.query<{ waiting_foreman_id: string | null }>("SELECT waiting_foreman_id FROM unit_runs WHERE id=?").get(owned.unit.id)?.waiting_foreman_id).toBe(owned.envelope.id);
    expect(store.getActionReceipt(owned.actionId)).toEqual(receipt);
    expect(store.getForemanMessage(hidden.envelope.id)?.status).toBe("failed");
    expect(store.eventsAfter().filter((event) => event.type === "foreman.message.requeued")).toHaveLength(1);
  } finally {
    await mailbox.stop();
    mailbox.remove();
    app.stop();
  }
});

test("keeps native Foreman sessions working beside the legacy foreman_sessions schema", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-schema-"));
  const dbPath = join(root, "factory.db");
  const legacy = new (await import("bun:sqlite")).Database(dbPath);
  legacy.exec("CREATE TABLE foreman_sessions (id TEXT PRIMARY KEY, wake_id TEXT NOT NULL, role TEXT NOT NULL, runtime TEXT NOT NULL, actor TEXT NOT NULL, model TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL, exit_code INTEGER, cost_usd REAL NOT NULL DEFAULT 0, turns INTEGER, outcome TEXT NOT NULL DEFAULT '{}', error TEXT, started_at TEXT NOT NULL, ended_at TEXT)");
  legacy.close();
  const app = createApp({ dbPath, legacyPath: dbPath, dispatchWork: false, foreman: { spawn: async () => fakeProcess([JSON.stringify({ type: "result", text: "已连接" })]) } });
  try {
    app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
    const posted = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hello" }),
    }));
    const body = await posted.json() as { foremanTurn: { id: string } };
    await app.foreman.dispatch(body.foremanTurn.id);
    expect(app.store.getForemanMessage(body.foremanTurn.id)?.status).toBe("done");
    expect(app.store.listTalkMessages().at(-1)?.body).toBe("已连接");
  } finally {
    app.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps Foreman queue sequence allocation monotonic across reopened stores", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-sequence-"));
  const dbPath = join(root, "factory.db");
  const first = createApp({ dbPath, legacyPath: dbPath, dispatchWork: false });
  const second = createApp({ dbPath, legacyPath: dbPath, dispatchWork: false });
  try {
    const firstEnvelope = first.store.queueForemanMessage("sequence-first", "first");
    const secondEnvelope = second.store.queueForemanMessage("sequence-second", "second");
    const rows = first.store.db.query<{ queue_seq: number }>("SELECT queue_seq FROM foreman_outbox ORDER BY queue_seq").all();
    expect(rows.map(({ queue_seq }) => Number(queue_seq))).toEqual([1, 2]);
    expect(firstEnvelope.id).not.toBe(secondEnvelope.id);
  } finally {
    first.stop();
    second.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("fences a stale Foreman claim after a replacement worker takes over", () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const queued = app.store.queueForemanMessage("fence-message", "fence");
    expect(app.store.claimForemanMessage(queued.id, "old-claim")?.status).toBe("claimed");
    app.store.db.query("UPDATE foreman_outbox SET status='queued',claim_token=NULL,claimed_at=NULL WHERE id=?").run(queued.id);
    expect(app.store.claimForemanMessage(queued.id, "new-claim")?.status).toBe("claimed");
    expect(app.store.touchForemanClaim(queued.id, "old-claim", true)).toBe(false);
    expect(app.store.touchForemanClaim(queued.id, "old-claim")).toBe(false);
    expect(app.store.completeForemanMessage(queued.id, "old-claim")).toBeUndefined();
    expect(app.store.completeForemanMessage(queued.id, "new-claim")?.status).toBe("done");
  } finally {
    app.stop();
  }
});

test("applies a container Foreman mailbox request within its intake scope", async () => {
  let root: string | undefined;
  let sourceOptions: { cloneRepositories?: boolean } | undefined;
  let sourcePrompt = "";
  const replies: MailboxReply[] = [];
  const app = createApp({
    dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { prepareSources: async (_project, options) => { sourceOptions = options; return undefined; }, spawn: async (argv, options) => {
      root = options.foremanMailbox;
      if (!root) throw new Error("Expected scoped mailbox");
      expect(options.trustedForeman).toBe(true);
      expect(options.network).toBe("bridge");
      expect(options.foremanWorkspace).toBeTruthy();
      expect(options.foremanWorkspace && existsSync(options.foremanWorkspace)).toBe(true);
      sourcePrompt = argv.join(" ");
      expect(options.env).not.toHaveProperty("FACTORY_DB_PATH");
      const ask = async (index: number, op: string, args: Record<string, unknown>) => {
        replies.push(await askMailbox(root!, index, op, args));
      };
      await ask(1, "business.units", { systemId: project.businessSystemId });
      await ask(2, "business.graph", { systemId: project.businessSystemId, graph });
      const releaseState = app.store.listGraphReleases(project.businessSystemId!);
      const activeReleaseId = releaseState?.activeReleaseId;
      if (!activeReleaseId) throw new Error("Expected active business graph release");
      const units = app.store.listBusinessUnits(project.businessSystemId!);
      if (units.length < 2) throw new Error("Expected business graph units");
      const draftGraph = { nodes: units.map(({ id, kind }) => ({ id, type: kind })), edges: [{ source: units[0].id, target: units[1].id }] };
      const draft = app.store.changeGraphRelease(project.businessSystemId!, { kind: "draft", graph: draftGraph });
      if (!draft.release) throw new Error("Expected graph draft");
      await ask(3, "business.graph.release.publish", { systemId: project.businessSystemId, releaseId: draft.release.id, expectedInputChanges: [] });
      await ask(4, "business.graph.release.rollback", { systemId: project.businessSystemId, releaseId: draft.release.id });
      await ask(5, "business.graph.release.shadow", { systemId: project.businessSystemId, releaseId: activeReleaseId });
      await ask(6, "business.graph", { systemId: other.id, graph });
      await ask(7, "vault.get", { systemId: project.businessSystemId });
      await ask(8, "business.artifact", { projectId: project.id, kind: "note", summary: "fixture", ref: "file:///tmp/unsafe" });
      await ask(9, "business.bind", { systemId: project.businessSystemId, unitId: project.id + ":operator", harness: "codex", model: "fixture-model" });
      await ask(10, "business.artifact", { projectId: project.id, kind: "note", summary: "fixture", ref: "material://note", files: [{ ref: "cas://blob" }] });
      await ask(11, "business.conversion", { systemId: project.businessSystemId, kind: "publish", summary: "fixture", inputs: ["material://note"] });
      await ask(12, "business.run", { systemId: project.businessSystemId, inputs: ["material://note"] });
      await ask(13, "project.register", { repoUrl: "https://code.example/new-system.git", systemId: project.businessSystemId });
      await ask(14, "business.improvements", { systemId: project.businessSystemId });
      await ask(15, "business.revisions", { systemId: project.businessSystemId });
      await ask(16, "business.controls", { systemId: project.businessSystemId });
      await ask(17, "business.system.update", { systemId: project.businessSystemId, hidden: true });
      await ask(18, "business.system.update", { systemId: project.businessSystemId, status: "disabled" });
      await ask(19, "business.script.update", { systemId: project.businessSystemId, unitId: project.id + ":operator", source: "console.log('script');" });
      await ask(20, "business.script.get", { systemId: project.businessSystemId, unitId: project.id + ":operator" });
      return fakeProcess([JSON.stringify({ type: "result", text: "已更新业务图" })]);
    } },
  });
  const other = app.store.createBusinessSystem({ name: "其他业务" });
  const graph = { nodes: [{ id: "operator" }, { id: "machine" }], edges: [{ source: "operator", target: "machine" }] };
  const intake = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "测试项目", repo_url: "https://example.invalid/repo" }),
  }));
  const body = await intake.json();
  const project = app.store.getProject(body.project_id)!;
  try {
    expect(intake.status).toBe(201);
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    await app.foreman.dispatch(body.foreman_inbox_id);
    expect(replies.map(({ error }) => error?.code ?? null)).toEqual([
      null, null, null, null, "FOREMAN_OPERATION_FAILED", "FOREMAN_OPERATION_INVALID", "FOREMAN_OPERATION_INVALID", "BUSINESS_ARTIFACT_OPERATION_RETIRED", null, "BUSINESS_ARTIFACT_OPERATION_RETIRED", "FOREMAN_OPERATION_INVALID", "FOREMAN_OPERATION_FAILED", "FOREMAN_OPERATION_INVALID", null, null, null, null, null, null, null,
    ]);
    expect(replies[0].result).toHaveLength(2);
    expect(replies[8].result).toMatchObject({ id: project.id + ":operator", harness: "codex", model: "fixture-model" });
    expect(replies[18].result).toMatchObject({ id: project.id + ":operator", language: "javascript" });
    expect(replies[19].result).toMatchObject({ id: project.id + ":operator", source: "console.log('script');" });
    expect(app.store.listArtifacts(project.id)).toEqual([]);
    expect(app.store.listBusinessConversions(project.businessSystemId!)).toEqual([]);
    expect(app.store.listBusinessRuns(project.businessSystemId!)).toHaveLength(0);
    const persistedGraph = app.store.getBusinessSystem(project.businessSystemId!)?.metadata.graph as { nodes?: unknown; edges?: unknown } | undefined;
    expect(Array.isArray(persistedGraph?.nodes)).toBe(true);
    expect(Array.isArray(persistedGraph?.edges)).toBe(true);
    expect(app.store.getBusinessSystem(other.id)?.metadata.graph).toBeUndefined();
    expect(app.store.getForemanMessage(body.foreman_inbox_id)?.businessStatus).toBe("applied");
    expect(sourcePrompt).toContain("MAO_FOREMAN_MAILBOX");
    expect(sourceOptions?.cloneRepositories).toBe(false);
    expect(sourcePrompt).not.toContain("其他业务");
    expect(app.store.getForemanMessage(body.foreman_inbox_id)?.status).toBe("done");
    expect(app.store.getBusinessSystem(project.businessSystemId!)?.status).toBe("disabled");
    expect(app.store.getBusinessSystem(project.businessSystemId!)?.metadata.hidden).toBe(true);
    expect(root && existsSync(root)).toBe(false);
  } finally { app.stop(); }
});

test("registers a repository from a general Foreman turn and uses its new scope", { timeout: 10_000 }, async () => {
  let registration: { projectId: string; systemId: string } | undefined;
  const graph = { nodes: [{ id: "operator" }, { id: "machine" }], edges: [{ source: "operator", target: "machine" }] };
  const app = createApp({
    dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { prepareSources: async () => undefined, spawn: async (_argv, options) => {
      const root = options.foremanMailbox!;
      const invalid = [
        "https://user:secret@code.example/team/private.git",
        "https://code.example/team/private.git?token=fixture-key",
        "file:///mnt/repo",
      ];
      for (const [index, repoUrl] of invalid.entries()) {
        const rejected = await askMailbox(root, index + 1, "project.register", { repoUrl });
        expect(rejected).toMatchObject({ ok: false, error: { code: "FOREMAN_OPERATION_INVALID" } });
      }
      const repository = { repoUrl: "https://code.example/team/sample.git" };
      const created = await askMailbox(root, 4, "project.register", repository);
      expect(created.ok).toBe(true);
      expect(await askMailbox(root, 4, "project.register", repository)).toEqual(created);
      registration = created.result as typeof registration;
      if (!registration) throw new Error("Expected repository registration");
      const { systemId, projectId } = registration;
      const units = await askMailbox(root, 5, "business.units", { systemId });
      expect(units.ok).toBe(true);
      expect(units.result).toHaveLength(2);
      expect((await askMailbox(root, 6, "business.graph", { systemId, graph })).ok).toBe(true);
      expect((await askMailbox(root, 7, "business.bind", { systemId, unitId: projectId + ":operator", harness: "codex" })).ok).toBe(true);
      expect((await askMailbox(root, 8, "business.run", { systemId })).ok).toBe(true);
      const credentialRequest = await askMailbox(root, 9, "project.secret.request", { projectId, name: "VIDEO_API_KEY" });
      expect(credentialRequest).toMatchObject({ ok: true, result: { status: "requested" } });
      return fakeProcess([JSON.stringify({ type: "result", text: "已登记并组装业务系统" })]);
    } },
  });
  try {
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    const talk = await app.fetch(new Request("http://localhost/api/v1/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "用这个仓库搭建业务系统" }),
    }));
    expect(talk.status).toBe(201);
    const [envelope] = app.store.listForemanInbox();
    await app.foreman.dispatch(envelope.id);
    expect(app.store.getForemanMessage(envelope.id)?.status).toBe("done");
    if (!registration) throw new Error("Missing repository registration");
    expect(app.store.listBusinessSystems()).toHaveLength(1);
    expect(app.store.getBusinessSystem(registration.systemId)?.metadata.graph).toEqual(graph);
    expect(app.store.getProject(registration.projectId)).toMatchObject({
      name: "sample", sources: [{ kind: "repo_url", repoUrl: "https://code.example/team/sample.git" }],
      secretRequests: [{ name: "VIDEO_API_KEY", status: "requested" }],
    });
    expect(app.store.listBusinessRuns(registration.systemId)).toHaveLength(1);
    expect(app.store.listForemanInbox()).toHaveLength(0);
    expect(app.events.after().filter(({ type }) => type === "foreman.message.queued")).toHaveLength(1);
  } finally { app.stop(); }
});

test("archives a Foreman directory, publishes a new revision, and mounts the active source", { timeout: 10_000 }, async () => {
  const storageRoot = mkdtempSync(join(tmpdir(), "mao-authored-source-"));
  let registration: { projectId: string; systemId: string; sourceId: string; sourceDigest: string } | undefined;
  const upstream = "https://code.example/team/sample.git";
  const app = createApp({
    storageRoot, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { spawn: async (_argv, options) => {
      const mailbox = options.foremanMailbox!;
      const workspace = options.foremanWorkspace!;
      const source = join(workspace, "example");
      mkdirSync(join(source, ".git"), { recursive: true });
      writeFileSync(join(source, ".git", "config"), "checkout metadata");
      writeFileSync(join(source, ".env"), "fixture private data");
      writeFileSync(join(source, ".env.example"), "EXAMPLE=");
      writeFileSync(join(source, "main.ts"), "export const value = 1");
      expect(await askMailbox(mailbox, 1, "project.register", { workspaceDir: "/workspace/../.home" })).toMatchObject({
        ok: false, error: { code: "PROJECT_SOURCE_INVALID" },
      });
      const params = { workspaceDir: "/workspace/example", repoUrl: upstream };
      const created = await askMailbox(mailbox, 2, "project.register", params);
      expect(created.ok).toBe(true);
      expect(await askMailbox(mailbox, 2, "project.register", params)).toEqual(created);
      registration = created.result as NonNullable<typeof registration>;
      const { projectId, sourceId, sourceDigest } = registration;
      writeFileSync(join(source, "main.ts"), "export const value = 2");
      expect(await askMailbox(mailbox, 3, "project.source.publish", {
        projectId, sourceId, workspaceDir: "example", expectedDigest: sourceDigest,
      })).toMatchObject({ ok: true, result: { projectId, sourceId } });
      expect(await askMailbox(mailbox, 4, "project.source.publish", {
        projectId, sourceId, workspaceDir: "example", expectedDigest: sourceDigest,
      })).toMatchObject({ ok: false, error: { code: "PROJECT_SOURCE_INVALID" } });
      return fakeProcess([JSON.stringify({ type: "result", text: "源码已登记与更新" })]);
    } },
  });
  try {
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    const talk = await app.fetch(new Request("http://localhost/api/v1/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "登记我的源码" }),
    }));
    expect(talk.status).toBe(201);
    const [envelope] = app.store.listForemanInbox();
    await app.foreman.dispatch(envelope.id);
    if (!registration) throw new Error("Missing project registration");
    const project = app.store.getProject(registration.projectId)!;
    expect(project.sources).toHaveLength(1);
    expect(project.sources[0]).toMatchObject({
      id: registration.sourceId, kind: "uploaded_file", metadata: {
        format: authoredProjectSourceFormat, upstream, revisions: [`cas://${registration.sourceDigest}`],
      },
    });
    const archived = await readAuthoredProjectSourceArchive(await app.storage.blob.get(registration.sourceDigest));
    expect([...archived.keys()].sort()).toEqual([".env.example", "main.ts"]);
    expect(new TextDecoder().decode(archived.get("main.ts"))).toBe("export const value = 1");
    const prepared = await prepareProjectSources(project, async (digest) => ({
      path: app.storage.blob.blobPath(digest), size: (await app.storage.blob.head(digest))!.size,
    }), [storageRoot], { cloneRepositories: false, strict: true });
    try {
      expect(await Bun.file(join(prepared.mounts[0].source, "main.ts")).text()).toBe("export const value = 2");
      expect(prepared.facts[0].source_digest).not.toBe(registration.sourceDigest);
    } finally { prepared.close(); }
  } finally { app.stop(); rmSync(storageRoot, { recursive: true, force: true }); }
});

test("publishes a modified repository from an async Foreman turn and checks it out for editing", { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-authored-"));
  const upstream = "https://code.example/team/upstream.git";
  let projectId: string;
  let sourceId: string;
  const app = createAsyncApp({
    root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    spawn: async (_argv, options) => {
      const mailbox = options.foremanMailbox!;
      const workspace = options.foremanWorkspace!;
      const checkout = join(workspace, "modified");
      mkdirSync(checkout);
      writeFileSync(join(checkout, "board.ts"), "export const board = []");
      const args = { projectId, sourceId, workspaceDir: "/workspace/modified" };
      const published = await askMailbox(mailbox, 1, "project.source.publish", args);
      expect(published).toMatchObject({ ok: true, result: { projectId, sourceId } });
      const { sourceDigest } = published.result as { sourceDigest: string };
      expect(await askMailbox(mailbox, 2, "project.source.checkout", {
        projectId, sourceId, workspaceDir: "next",
      })).toMatchObject({ ok: true, result: { sourceId, sourceDigest, workspaceDir: "next" } });
      expect(await Bun.file(join(workspace, "next", "board.ts")).text()).toBe("export const board = []");
      return fakeProcess([JSON.stringify({ type: "result", result: "已归档并取回更新" })]);
    },
  });
  try {
    const store = await app.store;
    const onboarded = (await store.onboardProject({ name: "Upstream", repoUrl: upstream }, false))!;
    projectId = onboarded.project.id;
    sourceId = onboarded.project.sources[0].id;
    await store.saveHarnessProfile({
      role: "foreman", runtime: "claude-code", model: "fixture", image: "registry.example/fixture@sha256:" + "a".repeat(64),
    });
    const { envelope } = await store.enqueueForemanTalk({
      body: "扩展这个仓库", metadata: { project_id: projectId, business_system_id: onboarded.project.businessSystemId },
    });
    await app.recoverQueuedWork();
    for (let attempt = 0; attempt < 150 && (await store.getForemanMessage(envelope.id))?.status !== "done"; attempt++) {
      await new Promise((done) => setTimeout(done, 20));
    }
    expect((await store.getForemanMessage(envelope.id))?.status).toBe("done");
    const sources = await store.listProjectSources(projectId);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      id: sourceId, kind: "uploaded_file", metadata: { format: authoredProjectSourceFormat, upstream },
    });
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("registers a requirements-only project without inventing a repository", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: { spawn: async () => fakeProcess([JSON.stringify({ type: "result", text: "已创建" })]) } });
  try {
    app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
    const posted = await app.fetch(new Request("http://localhost/api/web/talk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "请创建一个需求项目" }) }));
    const body = await posted.json() as { foremanTurn: { id: string } };
    const envelope = app.store.getForemanMessage(body.foremanTurn.id)!;
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-brief-"));
    try {
      const mailbox = (await import("../src/foreman-mailbox")).openForemanMailbox({ inboxId: envelope.id, systems: new Set(), projectSystem: () => undefined }, async (request) => app.fetch(request), app.registerRepository);
      const result = await askMailbox(mailbox.root, 1, "project.register", { name: "需求项目", requirements: "生成一个网页并提供可下载成品" });
      expect(result.ok).toBe(true);
      const projectId = (result.result as { projectId: string }).projectId;
      expect(app.store.getProject(projectId)?.sources).toEqual([]);
      expect(app.store.getProject(projectId)?.metadata).toMatchObject({ requirements: "生成一个网页并提供可下载成品" });
      await mailbox.stop();
      mailbox.remove();
    } finally { rmSync(root, { recursive: true, force: true }); }
  } finally { app.stop(); }
});

test("registers a text requirement without inventing a repository source", { timeout: 10_000 }, async () => {
  let registration: { projectId: string; systemId: string } | undefined;
  const graph = { nodes: [{ id: "operator" }, { id: "machine" }], edges: [{ source: "operator", target: "machine" }] };
  const app = createApp({
    dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { spawn: async (_argv, options) => {
      const root = options.foremanMailbox!;
      const created = await askMailbox(root, 1, "project.register", {
        name: "文本需求项目",
        requirements: "生成一份可下载的定制页面成品",
      });
      expect(created.ok).toBe(true);
      registration = created.result as typeof registration;
      if (!registration) throw new Error("Expected text requirement registration");
      const units = await askMailbox(root, 2, "business.units", { systemId: registration.systemId });
      expect(units.result).toHaveLength(2);
      expect((await askMailbox(root, 3, "business.graph", { systemId: registration.systemId, graph })).ok).toBe(true);
      expect((await askMailbox(root, 4, "business.bind", { systemId: registration.systemId, unitId: registration.projectId + ":operator", harness: "codex" })).ok).toBe(true);
      return fakeProcess([JSON.stringify({ type: "result", text: "已完成文本需求业务编排" })]);
    } },
  });
  try {
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    const talk = await app.fetch(new Request("http://localhost/api/v1/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "用纯文本需求创建业务系统" }),
    }));
    expect(talk.status).toBe(201);
    const [envelope] = app.store.listForemanInbox();
    await app.foreman.dispatch(envelope.id);
    expect(app.store.getForemanMessage(envelope.id)?.status).toBe("done");
    if (!registration) throw new Error("Missing text registration");
    expect(app.store.getProject(registration.projectId)).toMatchObject({
      name: "文本需求项目", sources: [], metadata: { requirements: "生成一份可下载的定制页面成品" },
    });
    expect(app.store.getBusinessSystem(registration.systemId)?.metadata.graph).toEqual(graph);
  } finally { app.stop(); }
});

test("adds a repo to an existing system in scope without opening another Foreman turn", { timeout: 10_000 }, async () => {
  let existingSystemId: string;
  let registeredProjectId: string | undefined;
  const app = createApp({
    dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { spawn: async (_argv, options) => {
      const root = options.foremanMailbox!;
      const late = app.store.createBusinessSystem({ name: "Created after the turn scope" });
      const repoUrl = "https://code.example/team/second.git";
      expect(await askMailbox(root, 1, "project.register", { repoUrl, systemId: late.id })).toMatchObject({
        ok: false, error: { code: "FOREMAN_OPERATION_INVALID" },
      });
      const input = { repoUrl, systemId: existingSystemId };
      const response = await askMailbox(root, 2, "project.register", input);
      expect(response).toMatchObject({ ok: true, result: { systemId: existingSystemId } });
      expect(await askMailbox(root, 2, "project.register", input)).toEqual(response);
      registeredProjectId = (response.result as { projectId: string }).projectId;
      expect((await askMailbox(root, 3, "business.units", { systemId: existingSystemId })).result).toHaveLength(4);
      return fakeProcess([JSON.stringify({ type: "result", text: "已添加项目" })]);
    } },
  });
  try {
    existingSystemId = app.store.createBusinessSystem({ name: "Existing system" }).id;
    const original = app.store.createIntake({ name: "First", business_system_id: existingSystemId });
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    const response = await app.fetch(new Request("http://localhost/api/v1/talk", {
      method: "POST", body: JSON.stringify({ text: "添加这个仓库到已有业务系统" }),
    }));
    expect(response.status).toBe(201);
    const [envelope] = app.store.listForemanInbox();
    await app.foreman.dispatch(envelope.id);

    expect(app.store.getForemanMessage(envelope.id)?.status).toBe("done");
    expect(app.store.listBusinessSystems()).toHaveLength(2);
    const projects = app.store.listProjects(existingSystemId);
    expect(projects.map(({ id }) => id).sort()).toEqual([original.id, registeredProjectId].sort());
    expect(projects.find(({ id }) => id === registeredProjectId)).toMatchObject({
      name: "second", sources: [{ kind: "repo_url", repoUrl: "https://code.example/team/second.git" }],
    });
    expect(app.events.after().filter(({ type }) => type === "business-system.created")).toHaveLength(0);
    expect(app.events.after().filter(({ type }) => type === "project.intake.created")).toHaveLength(1);
    expect(app.events.after().filter(({ type }) => type === "foreman.message.queued")).toHaveLength(1);
  } finally { app.stop(); }
});

test("guides a native Foreman to register repositories and read the assigned business graph", async () => {
  const prompts: string[] = [];
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: {
    spawn: (argv) => {
      prompts.push(argv.at(-1)!);
      return fakeProcess([JSON.stringify({ type: "result", text: "已处理本轮" })]);
    },
  } });
  try {
    const assigned = app.store.createBusinessSystem({ name: "Assigned system" });
    const separate = app.store.createBusinessSystem({ name: "Separate system" });
    app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
    const general = app.store.queueForemanMessage("ordinary-turn", "登记仓库");
    await app.foreman.dispatch(general.id);
    expect(prompts[0]).toContain("project.register");
    expect(prompts[0]).toContain("MAO_FOREMAN_MAILBOX");
    expect(prompts[0]).toContain("business.graph");
    expect(prompts[0]).toContain(separate.id);

    const response = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
      method: "POST",
      body: JSON.stringify({ business_system_id: assigned.id, repo_url: "https://example.test/assigned.git" }),
    }));
    expect(response.status).toBe(201);
    const { project_id: projectId, foreman_inbox_id: inboxId } = await response.json() as { project_id: string; foreman_inbox_id: string };
    await app.foreman.dispatch(inboxId);
    expect(prompts[1]).toContain(`本次项目 ID ${projectId}`);
    expect(prompts[1]).toContain(`本次业务系统 ID ${assigned.id}`);
    expect(prompts[1]).toContain("https://example.test/assigned.git");
    expect(prompts[1]).toContain("project.secret.request");
    expect(prompts[1]).not.toContain(separate.id);
    expect(prompts[1]).not.toContain("project register");
  } finally { app.stop(); }
});

test("requests one project credential through the intake Foreman mailbox without exposing any value", { timeout: 15_000 }, async () => {
  const deploymentValue = "FOREMAN_FIXTURE_DEPLOYMENT_KEY";
  const rejectedValue = "fixture-value-from-disallowed-mailbox-argument";
  const deploymentKey = "MAO_FOREMAN_ANTHROPIC_API_KEY";
  const deploymentEndpoint = "MAO_FOREMAN_ANTHROPIC_BASE_URL";
  const previousKey = process.env[deploymentKey];
  const previousEndpoint = process.env[deploymentEndpoint];
  let projectId: string;
  let otherProjectId: string;
  let request: MailboxReply | undefined;
  const app = createApp({
    dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { prepareSources: async () => undefined, spawn: async (argv, options) => {
      expect(argv.join(" ")).toContain("本次项目 ID " + projectId);
      expect(options.env?.ANTHROPIC_API_KEY === deploymentValue).toBe(true);
      const root = options.foremanMailbox!;
      const valid = { projectId, name: "VIDEO_API_KEY", purpose: "生成短片 " + deploymentValue, scope: "制作预览" };
      const invalid = [
        { ...valid, projectId: otherProjectId },
        { ...valid, name: "PATH" },
        { ...valid, name: deploymentValue },
        { ...valid, purpose: { value: rejectedValue } },
        { ...valid, value: rejectedValue },
      ];
      for (const [index, args] of invalid.entries()) {
        const reply = await askMailbox(root, index + 1, "project.secret.request", args);
        expect(reply).toMatchObject({ ok: false, result: null, error: { code: "FOREMAN_OPERATION_INVALID" } });
      }
      request = await askMailbox(root, 6, "project.secret.request", valid);
      const duplicate = await askMailbox(root, 7, "project.secret.request", { ...valid, purpose: "修改后的用途" });
      expect(duplicate.ok).toBe(true);
      expect(duplicate.result).toEqual(request.result);
      return fakeProcess([JSON.stringify({ type: "result", text: "项目已登记短片制作需求" })]);
    } },
  });
  try {
    process.env[deploymentKey] = deploymentValue;
    process.env[deploymentEndpoint] = "https://api.anthropic.com";
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    const intake = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "测试项目", repo_url: "https://example.invalid/project" }),
    }));
    expect(intake.status).toBe(201);
    const { project_id, foreman_inbox_id } = await intake.json();
    projectId = project_id;
    otherProjectId = app.store.createIntake({
      name: "同业务内的其他项目", repo_url: "https://example.invalid/other",
      business_system_id: app.store.getProject(projectId)!.businessSystemId,
    }).id;
    await app.foreman.dispatch(foreman_inbox_id);
    expect(app.store.getForemanMessage(foreman_inbox_id)?.status).toBe("done");
    const requests = app.store.listSecretRequests();
    expect(requests).toHaveLength(1);
    const [stored] = requests;
    expect(stored).toMatchObject({
      projectId, name: "VIDEO_API_KEY", status: "requested",
      metadata: { purpose: "生成短片 [REDACTED]", scope: "制作预览" },
    });
    expect(request).toMatchObject({ ok: true });
    expect(request?.result).toEqual({ id: stored.id, status: "requested" });
    const events = app.events.after().filter(({ type }) => type === "secret.requested");
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].data).toMatchObject({ id: stored.id, projectId, name: "VIDEO_API_KEY", status: "requested" });
    const visible = await app.fetch(new Request("http://localhost/api/web/secrets"));
    const secretViews = await visible.json();
    expect(secretViews).toMatchObject([{ id: stored.id, configured: false, request: { project_id: projectId, project_name: "测试项目" } }]);
    for (const value of [deploymentValue, rejectedValue, stored.vaultRef]) {
      expect(JSON.stringify([request, events, secretViews]).includes(value)).toBe(false);
    }
    expect(JSON.stringify(stored.metadata).includes(deploymentValue)).toBe(false);
  } finally {
    if (previousKey === undefined) delete process.env[deploymentKey]; else process.env[deploymentKey] = previousKey;
    if (previousEndpoint === undefined) delete process.env[deploymentEndpoint]; else process.env[deploymentEndpoint] = previousEndpoint;
    app.stop();
  }
});

test("gives the intake Foreman only registered upload bytes and the expressly selected folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-intake-source-"));
  const projectFolder = join(root, "project folder");
  const storageRoot = join(root, "factory");
  mkdirSync(projectFolder);
  await Bun.write(join(projectFolder, "readme.txt"), "selected folder");
  const bytes = Uint8Array.from([0, 1, 13, 255]);
  const mountsByTurn: ProjectSourceMount[][] = [];
  const app = createApp({
    dbPath: ":memory:", legacyPath: ":memory:", storageRoot, dispatchWork: false,
    runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
    foreman: { spawn: async (argv, options) => {
      const mounts = options.projectSources ?? [];
      mountsByTurn.push(mounts);
      if (mounts.length) {
        const prompt = argv.join(" ");
        expect(prompt).toContain("source name.bin");
        expect(prompt).toContain("/mao/sources/");
        expect(prompt).not.toContain(root);
        const folder = mounts.find(({ source }) => source === projectFolder)!;
        const upload = mounts.find(({ source }) => source !== projectFolder)!;
        expect(await Bun.file(join(folder.source, "readme.txt")).text()).toBe("selected folder");
        expect(new Uint8Array(await Bun.file(upload.source).arrayBuffer())).toEqual(bytes);
      }
      return fakeProcess([JSON.stringify({ type: "result", text: "已检查来源" })]);
    } },
  });
  try {
    app.store.saveHarnessProfile({
      runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image: "registry.example/foreman@sha256:" + "a".repeat(64),
    });
    const form = new FormData();
    form.set("name", "项目");
    form.set("local_folder", projectFolder);
    form.set("files", new File([bytes], "source name.bin"));
    const intakeUrl = "http://localhost/api/v1/projects/intake";
    const intake = await app.fetch(new Request(intakeUrl, { method: "POST", body: form }));
    const received = await intake.json();
    expect(intake.status).toBe(201);
    await app.foreman.dispatch(received.foreman_inbox_id);
    expect(app.store.getForemanMessage(received.foreman_inbox_id)?.status).toBe("done");
    expect(mountsByTurn[0].map(({ index }) => index)).toEqual([1, 2]);

    const symlink = join(root, "alias");
    symlinkSync(projectFolder, symlink, "junction");
    for (const folder of [symlink, storageRoot, root, join(projectFolder, "unsafe,syntax")]) {
      const response = await app.fetch(new Request(intakeUrl, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "拒绝不安全挂载", local_folder: folder }),
      }));
      const row = await response.json();
      await app.foreman.dispatch(row.foreman_inbox_id);
      expect(app.store.getForemanMessage(row.foreman_inbox_id)?.status).toBe("done");
      expect(mountsByTurn.at(-1)).toEqual([]);
    }
    const unregistered = "b".repeat(64);
    const blobFolder = join(storageRoot, "cas", "sha256", unregistered.slice(0, 2));
    mkdirSync(blobFolder, { recursive: true });
    await Bun.write(join(blobFolder, unregistered.slice(2)), "unregistered");
    const unknown = await app.fetch(new Request(intakeUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "未登记来源", uploaded_file_refs: ["cas://sha256:" + unregistered] }),
    }));
    const unregisteredIntake = await unknown.json();
    await app.foreman.dispatch(unregisteredIntake.foreman_inbox_id);
    expect(mountsByTurn.at(-1)).toEqual([]);
  } finally {
    app.stop();
    await rm(root, { recursive: true, force: true });
  }
});

describe("Foreman official Harness dispatch", () => {
  test("cancels an unclaimed turn during runtime readiness and preserves the state on reload", async () => {
    let finishReadiness!: () => void;
    let reportCheck!: () => void;
    const checked = new Promise<void>((resolve) => { reportCheck = resolve; });
    const waiting = new Promise<void>((resolve) => { finishReadiness = resolve; });
    const healthy = { available: true as const, platform: "linux" as const, executable: "fixture", machine: null, rootless: null };
    let launches = 0;
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => healthy, ensureReady: async () => { reportCheck(); await waiting; return healthy; } },
      foreman: { spawn: () => { launches++; return fakeProcess([]); } },
    });
    try {
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
        image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const posted = await app.fetch(new Request("http://localhost/api/web/talk", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "wait during runtime startup" }),
      }));
      expect(posted.status).toBe(201);
      const { message, foremanTurn } = await posted.json();
      expect(foremanTurn).toMatchObject({ messageId: message.id, status: "queued", cancellable: true });
      const work = app.foreman.dispatch(foremanTurn.id);
      await checked;
      const response = await cancelTurn(app, foremanTurn.id);
      expect(response.status).toBe(200);
      const cancellation = await response.json();
      const { foremanTurn: cancelled } = cancellation;
      expect(cancellation).toEqual({ foremanTurn: cancelled, retryAvailable: true, retryPath: "/api/web/foreman/cancelled/" + foremanTurn.id + "/retry" });
      expect(cancelled).toMatchObject({ id: foremanTurn.id, messageId: foremanTurn.messageId, status: "cancelled", cancellable: false, businessStatus: "failed", businessReason: "cancelled" });
      expect(typeof cancelled.completedAt).toBe("string");
      expect(typeof cancelled.lastEventAt).toBe("string");
      expect(typeof cancelled.elapsedMs).toBe("number");
      const retried = await cancelTurn(app, foremanTurn.id);
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual(cancellation);
      finishReadiness();
      await work;
      expect(launches).toBe(0);
      const bootstrap = await (await app.fetch(new Request("http://localhost/api/web/bootstrap"))).json();
      expect(bootstrap.foremanTurns.some((turn: { id: string }) => turn.id === cancelled.id)).toBe(false);
      expect(bootstrap.talk.some((item: { id: string }) => item.id === message.id)).toBe(false);
      expect(app.store.listTalkMessages()).toContainEqual(message);
      expect(app.events.after().filter(({ type }) => type === "foreman.message.cancelled").map(({ data }) => data)).toEqual([cancelled]);
      const done = await app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${foremanTurn.id}/done`, { method: "POST" }));
      expect(done.status).toBe(409);
      expect(app.events.after().some(({ type }) => type === "foreman.message.done")).toBe(false);
    } finally { finishReadiness(); await app.foreman.close(); app.stop(); }
  });

  test("interrupts a locally owned streaming turn while preserving earlier committed replies", async () => {
    const calls: string[][] = [];
    let killed = 0;
    let reportStreaming!: (id: string) => void;
    const streaming = new Promise<string>((resolve) => { reportStreaming = resolve; });
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      foreman: { spawn: (argv) => {
        calls.push(argv);
        if (calls.length === 2) return {
          stdout: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(
            JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "未完成的回复" } }) + "\n",
          )); } }),
          kill: () => { killed++; },
        };
        return fakeProcess([
          JSON.stringify({ type: "thread.started", thread_id: calls.length === 1 ? "first-session" : "new-session" }),
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: calls.length === 1 ? "保留第一条" : "后续完成" } }),
          JSON.stringify({ type: "turn.completed" }),
        ]);
      } },
    });
    const post = async (text: string) => (await (await app.fetch(new Request("http://localhost/api/v1/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
    }))).json()).foremanTurn;
    const stopListening = app.events.subscribe(({ type, data }) => {
      if (type === "foreman.reply.delta" && (data as { text: string }).text === "未完成的回复") reportStreaming((data as { inboxId: string }).inboxId);
    });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const first = await post("第一条已完成");
      await app.foreman.dispatch(first.id);
      const noCancel = await cancelTurn(app, first.id);
      expect(noCancel.status).toBe(409);
      expect(await noCancel.json()).toMatchObject({ foremanTurn: { id: first.id, status: "done", cancellable: false } });
      expect(app.store.foremanSession(profile.id)).toBe("first-session");

      const cancelled = await post("取消这一条");
      const work = app.foreman.dispatch(cancelled.id);
      expect(await streaming).toBe(cancelled.id);
      expect(app.foreman.pendingReplies()[cancelled.id]).toEqual("未完成的回复");
      const response = await cancelTurn(app, cancelled.id);
      expect(response.status).toBe(200);
      expect(app.foreman.pendingReplies()[cancelled.id]).toBeUndefined();
      await work;
      expect(killed).toBe(1);
      expect(app.store.foremanSession(profile.id)).toBeUndefined();
      expect(app.store.getForemanMessage(cancelled.id)?.status).toBe("cancelled");
      expect(app.events.after().some(({ type, data }) => type === "foreman.session.failed" && (data as { inboxId: string }).inboxId === cancelled.id)).toBe(false);
      expect(app.store.listTalkMessages().filter(({ role }) => role === "foreman").map(({ body }) => body)).toEqual(["保留第一条"]);

      const next = await post("继续下一条");
      await app.foreman.dispatch(next.id);
      expect(calls[1]).toContain("first-session");
      expect(calls[2]).not.toContain("resume");
      expect(calls[2].at(-1)).toContain("保留第一条");
      expect(calls[2].at(-1)).not.toContain("取消这一条");
      expect(app.store.foremanSession(profile.id)).toBe("new-session");
      expect(app.store.getForemanMessage(next.id)?.status).toBe("done");
    } finally { stopListening(); await app.foreman.close(); app.stop(); }
  });

  test("reports a conflict for another process's claim and leaves its turn available to finish", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-owner-"));
    const path = join(root, "business.db");
    const app = createApp({ dbPath: path, legacyPath: path, storageRoot: root, dispatchWork: false });
    const other = createApp({ dbPath: path, legacyPath: path, storageRoot: root, dispatchWork: false });
    try {
      const envelope = app.store.queueForemanMessage("cross-process", "别的进程处理");
      expect(other.store.claimForemanMessage(envelope.id)?.status).toBe("claimed");
      const response = await cancelTurn(app, envelope.id);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ foremanTurn: { id: envelope.id, status: "claimed", cancellable: false } });
      expect(await cancelTurn(app, "unknown").then(({ status }) => status)).toBe(404);
      expect(other.store.getForemanMessage(envelope.id)?.status).toBe("claimed");
      expect(other.store.finishForemanTurn(envelope.id, { reply: { body: "仍然可完成", metadata: {} } })).toHaveLength(2);
      expect(app.store.getForemanMessage(envelope.id)?.status).toBe("done");
      expect(app.events.after().some(({ type }) => type === "foreman.message.cancelled")).toBe(false);
    } finally { other.stop(); app.stop(); await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 }); }
  });

  test("new Foreman sessions isolate prior replies and preserve historical follow-ups", async () => {
    const calls: string[][] = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, clock: new FakeClock(),
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn: argv => {
        calls.push(argv);
        return fakeProcess([JSON.stringify({ type: "result", result: "回复-" + calls.length, session_id: "cursor-" + calls.length })]);
      } },
    });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const old = app.store.enqueueForemanTalk({ body: "原对话请求" }).envelope;
      app.store.claimForemanMessage(old.id, "claim");
      app.store.saveForemanSession(profile.id, "previous");
      expect(app.store.clearForemanSessions()).toBe(1);
      app.store.finishForemanTurn(old.id, { claimToken: "claim", reply: { body: "原对话迟到回复", metadata: {} },
        session: { profileId: profile.id, sessionId: "late" } });
      expect(app.store.foremanSession(profile.id)).toBeUndefined();
      const fresh = app.store.enqueueForemanTalk({ body: "新对话请求" }).envelope;
      await app.foreman.dispatch(fresh.id);
      expect(calls[0]).not.toContain("--resume");
      expect(calls[0].at(-1)).not.toContain("原对话");
      expect(app.store.appendForemanConversation(old.id, "继续原任务")?.envelope.status).toBe("queued");
      await app.foreman.dispatch(old.id);
      expect(calls[1]).not.toContain("--resume");
      expect(calls[1].at(-1)).toContain("原对话请求");
      expect(calls[1].at(-1)).toContain("原对话迟到回复");
      expect(calls[1].at(-1)).toContain("继续原任务");
      expect(calls[1].at(-1)).not.toContain("新对话请求");
      expect(app.store.foremanSession(profile.id)).toBe("cursor-1");
      const other = app.store.enqueueForemanTalk({ body: "另一条无关请求" }).envelope;
      await app.foreman.dispatch(other.id);
      expect(app.store.appendForemanConversation(fresh.id, "按第一条回复继续")?.envelope.status).toBe("queued");
      await app.foreman.dispatch(fresh.id);
      expect(calls[3]).not.toContain("--resume");
      expect(calls[3].at(-1)).toContain("回复-1");
      expect(calls[3].at(-1)).toContain("按第一条回复继续");
      expect(calls[3].at(-1)).not.toContain("另一条无关请求");
    } finally { app.stop(); }
  });

  test("provides causal and bounded Foreman history including project intake turns", async () => {
    const prompts: string[] = [];
    let nextId = 1_000;
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      clock: new FakeClock(), uuid: () => `fixture-${--nextId}`,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn: (argv) => {
        prompts.push(argv.at(-1)!);
        return fakeProcess([JSON.stringify({ type: "result", text: "收到" })]);
      } },
    });
    const queue = (body: string, metadata: Record<string, unknown> = {}) => {
      const message = app.store.addTalkMessage({ body, metadata });
      return app.store.queueForemanMessage(message.id, message.body);
    };
    const finish = (body: string, reply: string, metadata: Record<string, unknown> = {}) => {
      const envelope = queue(body, metadata);
      app.store.addTalkMessage({ role: "foreman", body: reply, metadata: { inbox_id: envelope.id } });
      app.store.completeForemanMessage(envelope.id);
      return envelope;
    };
    try {
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
        image: `registry.example/foreman@sha256:${"0".repeat(64)}` });
      finish("最旧消息", "最旧回复");
      finish("前序一", "回复一");
      finish("前序二", "回复二");
      finish("前序三", "回复三");
      const long = "长".repeat(1000);
      finish(long + "截断的用户尾部", long + "截断的厂长尾部");
      finish("私有项目接入说明", "私有项目接入回复", { source: "project-intake" });
      const failed = queue("失败的对话");
      app.store.claimForemanMessage(failed.id);
      app.store.failForemanMessage(failed.id);
      expect(app.store.listHumanActionCards().filter(({ kind, sourceRef }) => kind === "foreman_failed" && sourceRef === failed.id)).toHaveLength(1);
      const pending = queue("尚未处理的前序来信");
      const current = queue("当前问题");
      const futureDone = finish("未来已完成来信", "未来已完成回复");
      const future = queue("未来待处理来信");
      expect(current.createdAt).toBe(futureDone.createdAt);
      expect(app.store.listQueuedForemanMessageIds()).toEqual([pending.id, current.id, future.id]);
      await app.foreman.dispatch(current.id);
      const history = prompts[0].match(/(?:历史对话[^\n]*|Conversation history[^\n]*)\n(.*?)\n\n/s)?.[1];
      expect(history).toBeDefined();
      expect(JSON.parse(history!)).toEqual([
        { user: "前序二", foreman: "回复二" }, { user: "前序三", foreman: "回复三" },
        { user: long, foreman: long }, { user: "私有项目接入说明", foreman: "私有项目接入回复" },
      ]);
      expect(prompts[0]).toContain("当前来信\n当前问题");
      expect(prompts[0]).not.toContain("未来");

      const intake = queue("本次项目接入", { source: "project-intake" });
      await app.foreman.dispatch(intake.id);
      expect(prompts[1]).toContain("本次项目接入");
      expect(prompts[1]).toContain("历史对话");
      expect(prompts[1]).toContain("当前来信\n本次项目接入");
      expect(prompts[1]).toContain("当前问题");
    } finally { app.stop(); }
  });

  test("human Foreman retry requeues the failed turn and records the selected action", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const message = app.store.addTalkMessage({ body: "会失败的 Foreman 轮次", metadata: {} });
      const envelope = app.store.queueForemanMessage(message.id, message.body);
      app.store.claimForemanMessage(envelope.id, "failed-claim");
      app.store.failForemanMessage(envelope.id, { sessionId: "fixture-session", harness: "claude-code", reason: "official-harness-failed" }, "failed-claim");
      const card = app.store.listHumanActionCards().find(({ sourceRef }) => sourceRef === envelope.id)!;
      const claimed = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/claim`, { method: "POST", body: JSON.stringify({ by: "tester" }) }));
      const claim = await claimed.json() as { claimToken: string };
      const answered = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: claim.claimToken, answer: { action: "retry" }, by: "tester" }),
      }));
      expect(answered.status).toBe(200);
      expect(await answered.json()).toMatchObject({ status: "answered", answer: { action: "retry" }, answeredBy: "tester" });
      expect(app.store.getForemanMessage(envelope.id)?.status).toBe("queued");
    } finally { app.stop(); }
  });

  test("sync Foreman creates one retryable card after a Harness failure", async () => {
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      foreman: { spawn: () => fakeProcess([JSON.stringify({ type: "error", message: "503 Service Unavailable" })]) },
    });
    try {
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const { envelope } = app.store.enqueueForemanTalk({ role: "user", body: "触发一次 Harness 失败", metadata: {} }, true);
      await app.foreman.dispatch(envelope.id);
      expect(app.store.getForemanMessage(envelope.id)).toMatchObject({ status: "failed", businessStatus: "failed" });
      const cards = app.store.listHumanActionCards().filter(({ kind, sourceRef }) => kind === "foreman_failed" && sourceRef === envelope.id);
      expect(cards).toHaveLength(1);
      expect(cards[0]?.answerSchema).toMatchObject({ properties: { action: { enum: ["retry", "acknowledge"] } } });
      expect(app.store.retryForemanMessage(envelope.id, "tester")).toMatchObject({ id: envelope.id, status: "queued" });
    } finally { app.stop(); }
  });

  test("Foreman uploads stay with the requesting conversation and its approved plan", { timeout: 30_000 }, async () => {
    for (const mode of ["sync", "async"] as const) {
      const root = mkdtempSync(join(tmpdir(), "mao-upload-plan-"));
      const sessionId = randomUUID();
      const prompts: string[] = [];
      const mounts: string[] = [];
      const replies: MailboxReply[] = [];
      const spawn: OfficialSpawn = async (argv, options) => {
        prompts.push(argv.join(" "));
        const mailbox = options.foremanMailbox!;
        let result = "完成";
        if (prompts.length === 1) {
          await askMailbox(mailbox, 1, "operator.signal", {
            kind: "question", input: "project_upload", requestId: "orders", summary: "请提供订单脚本",
          });
        } else if (prompts.length <= 3) {
          const source = options.projectSources![0].source;
          mounts.push(source);
          const file = await Bun.file(join(source, "src", "orders.ts")).text();
          if (file !== "export const field = 'total'") throw new Error("unexpected upload");
          if (prompts.length === 2) result = "<proposed_plan>\n登记订单脚本\n</proposed_plan>";
          else {
            mkdirSync(join(options.foremanWorkspace!, "orders", "src"), { recursive: true });
            writeFileSync(join(options.foremanWorkspace!, "orders", "src", "orders.ts"), file);
          }
          replies.push(await askMailbox(mailbox, prompts.length, "project.register", { workspaceDir: "orders" }));
        } else if (options.projectSources?.length) throw new Error("unrelated inbox received files");
        return fakeProcess([
          JSON.stringify({ type: "thread.started", thread_id: sessionId }),
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: result } }),
          JSON.stringify({ type: "turn.completed" }),
        ]);
      };
      const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
        runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
        foreman: { spawn } }) : undefined;
      const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
        ensureRuntime: async () => {}, spawn }) : undefined;
      const app = sync ?? asynchronous!;
      try {
        const store = await app.store;
        const run = async (id: string, status: "paused" | "done") => {
          if (sync) await sync.foreman.dispatch(id);
          else await asynchronous!.recoverQueuedWork();
          for (let i = 0; i < 300; i++) {
            const message = await store.getForemanMessage(id);
            if (message?.status === "failed") throw new Error(message.businessReason);
            if (message?.status === status) return;
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          throw new Error(mode + " inbox did not reach " + status);
        };
        await store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
          image: "registry.example/foreman@sha256:" + "a".repeat(64) });
        const { envelope } = await store.enqueueForemanTalk({ role: "user", body: "使用我本地的订单脚本", metadata: { foreman_mode: "plan" } });
        await run(envelope.id, "paused");
        const card = (await store.listHumanActionCards()).find(item => item.sourceRef === envelope.id)!;
        expect(card.payload).toMatchObject({ input: "project_upload", requestId: "orders", allowCustomInput: false });
        const claimed = await store.claimHumanActionCard(card.id, "human");
        const body = new FormData();
        body.set("claim_token", claimed!.claimToken!);
        body.append("files", new File(["export const field = 'total'"], "orders.ts"));
        body.append("paths", "src/orders.ts");
        const response = await app.fetch(new Request("http://localhost/api/v1/human-actions/" + card.id + "/answer", { method: "POST", body }));
        expect(response.status).toBe(200);
        await run(envelope.id, "done");
        expect(prompts[0]).toContain("input=project_upload");
        expect(prompts[1]).toContain("使用我本地的订单脚本");
        expect(replies[0]).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
        expect(await store.listProjects()).toHaveLength(0);
        const plan = await store.getForemanPlan(envelope.id);
        expect(plan?.status).toBe("ready");
        const execution = await store.executeForemanPlan(envelope.id, plan!.version);
        if (!execution.queued) throw new Error("expected an approved execution inbox");
        await run(execution.queued.envelope.id, "done");
        expect(replies[1]).toMatchObject({ ok: true });
        expect(await store.listProjects()).toHaveLength(1);
        for (const prompt of prompts.slice(1, 3)) {
          expect(prompt).toContain("/mao/sources/1");
          expect(prompt).not.toContain("mao-foreman-upload-");
        }
        const other = await store.enqueueForemanTalk({ role: "user", body: "另一条消息", metadata: {} });
        await run(other.envelope.id, "done");
        expect(prompts[3]).not.toContain("/mao/sources/1");
        expect(mounts).toHaveLength(2);
        expect(mounts.some(path => existsSync(path))).toBe(false);
      } finally {
        await app.shutdown();
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  });

  test("sync and async Foreman structured questions pause and resume the original inbox", { timeout: 30_000 }, async () => {
    for (const mode of ["sync", "async"] as const) {
      const root = mkdtempSync(join(tmpdir(), "mao-foreman-question-"));
      const spawn: OfficialSpawn = async (_argv, options) => {
        if (!options.foremanMailbox) throw new Error("Expected a Foreman mailbox");
        const signal = await askMailbox(options.foremanMailbox, 1, "operator.signal", {
          kind: "question", summary: "选择首期范围", detail: "请选择一个首期交付范围。",
          options: [{ value: "mvp", label: "可运行 MVP" }, { value: "production", label: "端到端生产" }],
        });
        expect(signal).toMatchObject({ ok: true, result: { accepted: true, paused: true } });
        return fakeProcess([JSON.stringify({ type: "result", result: "等待用户选择" })]);
      };
      const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false, foreman: { spawn } }) : undefined;
      const asynchronous = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, ensureRuntime: async () => {}, spawn }) : undefined;
      try {
        const app = sync ?? asynchronous!;
        const store = sync?.store ?? await asynchronous!.store;
        await store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
        const queued = await store.enqueueForemanTalk({ role: "user", body: "请选择首期范围", metadata: {} });
        if (sync) await sync.foreman.dispatch(queued.envelope.id);
        else {
          await asynchronous!.recoverQueuedWork();
          for (let attempt = 0; attempt < 100 && (await store.getForemanMessage(queued.envelope.id))?.status !== "paused"; attempt++) {
            await new Promise((done) => setTimeout(done, 10));
          }
        }
        const card = (await store.listHumanActionCards()).find((item) => item.kind === "foreman_question" && item.sourceRef === queued.envelope.id);
        expect(card).toMatchObject({
          sourceRef: queued.envelope.id,
          payload: {
            options: [{ value: "mvp", label: "可运行 MVP" }, { value: "production", label: "端到端生产" }],
            allowCustomInput: true,
          },
        });
        const claimed = await app.fetch(new Request(`http://localhost/${mode === "sync" ? "api/v1" : "api/async"}/human-actions/${card!.id}/claim`, { method: "POST", body: JSON.stringify({ by: "tester" }) }));
        const claim = await claimed.json() as { claimToken: string };
        const answered = await app.fetch(new Request(`http://localhost/${mode === "sync" ? "api/v1" : "api/async"}/human-actions/${card!.id}/answer`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: claim.claimToken, answer: { action: "select", value: "不复用，重新搭建" }, by: "tester" }),
        }));
        expect(answered.status).toBe(200);
        expect(["queued", "claimed"]).toContain((await store.getForemanMessage(queued.envelope.id))?.status);
        expect((await store.listTalkMessages()).some((message) => message.metadata.inbox_id === queued.envelope.id && message.body === "不复用，重新搭建")).toBe(true);
      } finally {
        if (sync) sync.stop();
        else await asynchronous!.shutdown();
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test("binds each Foreman deployment credential to its vendor profile and endpoint", () => {
    const keys = ["MAO_FOREMAN_ANTHROPIC_API_KEY", "MAO_FOREMAN_ANTHROPIC_BASE_URL", "MAO_FOREMAN_CODEX_API_KEY", "MAO_FOREMAN_CODEX_BASE_URL", "MAO_FOREMAN_KIMI_API_KEY", "MAO_FOREMAN_KIMI_BASE_URL", "MAO_FOREMAN_DEEPSEEK_API_KEY", "MAO_FOREMAN_DEEPSEEK_BASE_URL"];
    const previous = keys.map((key) => process.env[key]);
    try {
      process.env.MAO_FOREMAN_ANTHROPIC_API_KEY = "claude-fixture";
      delete process.env.MAO_FOREMAN_ANTHROPIC_BASE_URL;
      process.env.MAO_FOREMAN_CODEX_API_KEY = "codex-fixture";
      process.env.MAO_FOREMAN_CODEX_BASE_URL = "https://approved.example/v1";
      process.env.MAO_FOREMAN_KIMI_API_KEY = "kimi-fixture";
      process.env.MAO_FOREMAN_KIMI_BASE_URL = "https://kimi.example/coding";
      process.env.MAO_FOREMAN_DEEPSEEK_API_KEY = "deepseek-fixture";
      process.env.MAO_FOREMAN_DEEPSEEK_BASE_URL = "https://deepseek.example/v1";
      const profile = { role: "foreman", runtime: "claude-code", baseUrl: "" };
      expect(foremanCredential(profile)).toEqual({ variable: "ANTHROPIC_API_KEY", value: "claude-fixture", baseUrl: "https://api.anthropic.com" });
      expect(foremanCredential({ ...profile, role: "operator" })).toBeUndefined();
      expect(foremanCredential({ ...profile, baseUrl: "http://api.anthropic.com" })).toBeUndefined();
      expect(foremanCredential({ ...profile, baseUrl: "https://api.anthropic.com.other.example" })).toBeUndefined();
      const codex = { ...profile, runtime: "codex" };
      expect(foremanCredential(codex)).toBeUndefined();
      expect(foremanCredential({ ...codex, baseUrl: "https://approved.example/other" })).toBeUndefined();
      expect(foremanCredential({ ...codex, baseUrl: "https://approved.example/v1/" })).toEqual({ variable: "OPENAI_API_KEY", value: "codex-fixture", baseUrl: "https://approved.example/v1/" });
      expect(foremanCredential({ ...codex, baseUrl: "https://approved.example/v1?api_key=secret" })).toBeUndefined();
      const kimi = { ...profile, runtime: "kimi-code" };
      expect(foremanCredential(kimi)).toEqual({ variable: "KIMI_API_KEY", value: "kimi-fixture", baseUrl: "https://kimi.example/coding" });
      expect(foremanCredential({ ...kimi, baseUrl: "https://kimi.example/coding?token=secret" })).toBeUndefined();
      const deepseek = { ...profile, runtime: "deepseek-harness" };
      expect(foremanCredential(deepseek)).toEqual({ variable: "DEEPSEEK_API_KEY", value: "deepseek-fixture", baseUrl: "https://deepseek.example/v1" });
    } finally {
      keys.forEach((key, index) => {
        if (previous[index] === undefined) delete process.env[key];
        else process.env[key] = previous[index];
      });
    }
  });

  test("forwards one configured Foreman credential and redacts it across reply deltas", async () => {
    const key = "MAO_FOREMAN_ANTHROPIC_API_KEY";
    const endpoint = "MAO_FOREMAN_ANTHROPIC_BASE_URL";
    const previous = [process.env[key], process.env[endpoint]];
    const secret = "key-fixture-split-by-official-harness";
    process.env[key] = secret;
    delete process.env[endpoint];
    let received: Record<string, string> = {};
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: { spawn: (_argv, options) => {
      received = options.env;
      return fakeProcess([
        JSON.stringify({ type: "system", session_id: secret }),
        JSON.stringify({ type: "assistant", text: "结果 " + secret.slice(0, 7) }),
        JSON.stringify({ type: "assistant", text: secret.slice(7) + " 已处理" }),
        JSON.stringify({ type: "result", text: "完成" }),
      ]);
    } } });
    try {
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session", secretRef: "vault://historical-ref" });
      app.vault.put("vault://historical-ref", secret);
      const envelope = app.store.queueForemanMessage("turn-redact", "处理项目");
      await app.foreman.dispatch(envelope.id);
      expect(received.ANTHROPIC_API_KEY === secret).toBe(true);
      expect(received[key]).toBeUndefined();
      expect(app.store.listTalkMessages().map(({ body }) => body)).toEqual(["结果 [REDACTED] 已处理"]);
      expect(JSON.stringify(app.events.after()).includes(secret)).toBe(false);
      const response = await app.fetch(new Request("http://localhost/api/web/harnesses"));
      const payload = await response.text();
      expect(payload).toContain('"api_key_configured":true');
      expect(payload.includes(secret)).toBe(false);
      expect(payload).not.toContain("vault://historical-ref");
    } finally {
      app.stop();
      [key, endpoint].forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
      });
    }
  });

  test("does not impose the profile session timeout on a Foreman turn", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: { spawn: () => ({
      stdout: new ReadableStream({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "result", text: "长任务已完成" })}\n`));
            controller.close();
          }, 1_100);
        },
      }),
      kill() {},
    }) } });
    try {
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const envelope = app.store.queueForemanMessage("turn-long", "执行长任务");
      await app.foreman.dispatch(envelope.id);
      expect(app.store.getForemanMessage(envelope.id)?.status).toBe("done");
      expect(app.store.listTalkMessages().at(-1)?.body).toBe("长任务已完成");
    } finally { app.stop(); }
  });

  test("claims queued intent, streams deltas and persists a reply", async () => {
    const dbPath = `.factory/foreman-${randomUUID()}.db`;
    let factoryEnv: Record<string, string> = {};
    const app = createApp({
      dbPath,
      legacyPath: dbPath,
      storageRoot: ".factory",
      foreman: { spawn: (_argv, options) => {
        factoryEnv = options.env;
        return fakeProcess([
          JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "我会先建立生产单元。" }] } }),
          JSON.stringify({ type: "result", text: "已开始" }),
        ]);
      } },
    });
    const committedReplies: Array<string | undefined> = [];
    app.events.subscribe(({ seq, type }) => {
      if (type === "foreman.session.text.delta") {
        const [reply] = app.events.after(seq, 1);
        committedReplies.push(reply?.type === "foreman.reply.delta" ? (reply.data as { text?: string }).text : undefined);
      }
    });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "https://example.invalid", model: "codex-test", mode: "session" });
      expect(profile.role).toBe("foreman");
      const response = await app.fetch(new Request("http://localhost/api/v1/talk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "建立一个视频业务系统" }) }));
      expect(response.status).toBe(201);
      for (let attempt = 0; attempt < 20 && app.store.listTalkMessages().filter((item) => item.role === "foreman").length === 0; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(app.store.listTalkMessages().some((item) => item.role === "foreman" && item.body.includes("我会先建立生产单元。"))).toBe(true);
      expect(committedReplies).toEqual(["我会先建立生产单元。"]);
      expect(factoryEnv).toMatchObject({ FACTORY_ROOT: resolve(".factory"), BUSINESS_DB_PATH: resolve(dbPath), FACTORY_DB_PATH: resolve(dbPath) });
      expect(app.store.listForemanInbox()).toHaveLength(0);
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("settles a CLI turn after the final streamed reply instead of waiting for process EOF", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: {
      spawn: () => fakeProcess([
        JSON.stringify({ type: "turn.completed" }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "已收到。" }] } }),
        JSON.stringify({ type: "turn.completed" }),
      ]),
    } });
    try {
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const queued = app.store.queueForemanMessage("early-terminal", "hello");
      await app.foreman.dispatch(queued.id);
      expect(app.store.getForemanMessage(queued.id)?.status).toBe("done");
      expect(app.store.listTalkMessages().at(-1)?.body).toBe("已收到。");
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("waits past Codex reasoning items for the final agent message", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: {
      spawn: () => fakeProcess([
        JSON.stringify({ type: "thread.started", thread_id: "reasoning-session" }),
        JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "Planning repository inspection" } }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "最终回复" } }),
        JSON.stringify({ type: "turn.completed" }),
      ]),
    } });
    try {
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const queued = app.store.queueForemanMessage("reasoning-turn", "继续处理");
      await app.foreman.dispatch(queued.id);
      expect(app.store.listTalkMessages().at(-1)?.body).toBe("最终回复");
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("resumes the official session ID on the next native turn", async () => {
    const calls: string[][] = [];
    const sessionId = "a9919900-0000-4111-9111-100000000000";
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", foreman: { spawn: (argv) => {
      calls.push(argv);
      return fakeProcess([
        JSON.stringify({ type: "thread.started", thread_id: sessionId }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "进度已更新。" } }),
        JSON.stringify({ type: "turn.completed" }),
      ]);
    } } });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const first = app.store.queueForemanMessage("turn-1", "创建项目");
      const second = app.store.queueForemanMessage("turn-2", "接着做");
      await Promise.all([app.foreman.dispatch(first.id), app.foreman.dispatch(second.id)]);
      expect(app.store.foremanSession(profile.id)).toBe(sessionId);
      expect(calls[0]).not.toContain("resume");
      expect(calls[1].slice(0, 3)).toEqual(["codex", "exec", "resume"]);
      expect(calls[1]).toContain(sessionId);
      for (const argv of calls) {
        expect(argv.at(-1)).toContain("你是本工厂厂长");
        expect(argv.at(-1)).toContain("按真实回执检查运行");
      }
      expect(calls[1].at(-1)).not.toContain("历史对话");
      expect(app.store.listTalkMessages().map(({ body }) => body)).toEqual(["进度已更新。", "进度已更新。"]);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("resumes the official session ID across trusted Foreman containers", async () => {
    const calls: string[][] = [];
    const sessionId = "b9919900-0000-4111-9111-100000000000";
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, runtime: { health: async () => ({ available: true, platform: process.platform, executable: "fixture", machine: null, rootless: true }) }, foreman: {
      spawn: (argv) => {
        calls.push(argv);
        return fakeProcess([
          JSON.stringify({ type: "thread.started", thread_id: sessionId }),
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "容器会话已继续。" } }),
          JSON.stringify({ type: "turn.completed" }),
        ]);
      },
    } });
    try {
      const profile = app.store.saveHarnessProfile({
        runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "resident",
        executionMode: "trusted_container", image: "registry.example/foreman@sha256:" + "a".repeat(64), network: "bridge",
      });
      const first = app.store.queueForemanMessage("container-turn-1", "准备项目");
      const second = app.store.queueForemanMessage("container-turn-2", "接着做");
      await Promise.all([app.foreman.dispatch(first.id), app.foreman.dispatch(second.id)]);
      expect(app.store.foremanSession(profile.id)).toBe(sessionId);
      expect(calls[0]).not.toContain("resume");
      expect(calls[1].slice(0, 3)).toEqual(["codex", "exec", "resume"]);
      expect(calls[1]).toContain(sessionId);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("does not persist a synthetic CLI session ID and replays the prior turn", async () => {
    const calls: string[][] = [];
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: { spawn: (argv) => {
      calls.push(argv);
      return fakeProcess([JSON.stringify({ type: "result", text: calls.length === 1 ? "第一轮完成" : "第二轮完成" })]);
    } } });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const first = app.store.addTalkMessage({ body: "先处理这个项目" });
      const firstTurn = app.store.queueForemanMessage(first.id, first.body);
      await app.foreman.dispatch(firstTurn.id);
      expect(app.store.foremanSession(profile.id)).toBeUndefined();
      expect(app.store.listTalkMessages().at(-1)?.metadata.turn_id).toBe(firstTurn.id);

      const second = app.store.addTalkMessage({ body: "继续刚才的工作" });
      const secondTurn = app.store.queueForemanMessage(second.id, second.body);
      await app.foreman.dispatch(secondTurn.id);
      expect(calls[1]).not.toContain("resume");
      expect(calls[1].at(-1)).toContain("第一轮完成");
      expect(app.store.getForemanMessage(secondTurn.id)?.status).toBe("done");
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("surfaces a rejected official resume cursor without an automatic fallback", async () => {
    const calls: string[][] = [];
    const sessionId = "resume-session-1";
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: { spawn: (argv) => {
      calls.push(argv);
      if (calls.length === 2) return fakeProcess([JSON.stringify({ type: "error", message: "session not found" })]);
      return fakeProcess([
        JSON.stringify({ type: "thread.started", thread_id: calls.length === 1 ? sessionId : "fresh-session" }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: calls.length === 1 ? "首轮完成" : "回退后完成" } }),
        JSON.stringify({ type: "turn.completed" }),
      ]);
    } } });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const queue = (body: string) => {
        const message = app.store.addTalkMessage({ body });
        return app.store.queueForemanMessage(message.id, body);
      };
      const first = queue("建立初始上下文");
      await app.foreman.dispatch(first.id);
      expect(app.store.foremanSession(profile.id)).toBe(sessionId);

      const second = queue("继续初始上下文");
      await app.foreman.dispatch(second.id);
      expect(calls).toHaveLength(2);
      expect(calls[1].slice(0, 3)).toEqual(["codex", "exec", "resume"]);
      expect(calls[1]).toContain(sessionId);
      expect(app.store.foremanSession(profile.id)).toBe(sessionId);
      expect(app.store.getForemanMessage(second.id)?.status).toBe("failed");
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("persists Foreman turn timing and causal inbox metadata", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: {
      spawn: () => fakeProcess([JSON.stringify({ type: "result", text: "已完成" })]),
    } });
    try {
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const posted = await app.fetch(new Request("http://localhost/api/web/talk", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "计时并关联这一轮" }),
      }));
      const body = await posted.json() as { message: { id: string; metadata: Record<string, unknown> }; foremanTurn: { id: string } };
      expect(body.message.metadata.inbox_id).toBe(body.foremanTurn.id);
      await app.foreman.dispatch(body.foremanTurn.id);
      const turn = app.store.getForemanMessage(body.foremanTurn.id);
      expect(turn?.status).toBe("done");
      expect(typeof turn?.startedAt).toBe("string");
      expect(typeof turn?.lastEventAt).toBe("string");
      expect(typeof turn?.completedAt).toBe("string");
      expect(typeof turn?.elapsedMs).toBe("number");
      expect(app.store.listTalkMessages().at(-1)?.metadata.inbox_id).toBe(body.foremanTurn.id);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("retains the official session cursor if persisting completion fails", async () => {
    const sessionId = "a9919900-0000-4111-9111-200000000000";
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, foreman: {
      spawn: () => fakeProcess([
        JSON.stringify({ type: "thread.started", thread_id: sessionId }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Fixture reply" } }),
        JSON.stringify({ type: "turn.completed" }),
      ]),
    } });
    const terminalEvents: string[] = [];
    app.events.subscribe(({ type }) => {
      if (type === "talk.foreman.replied" || type === "foreman.message.done") terminalEvents.push(type);
    });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      app.store.saveForemanSession(profile.id, "previous-session");
      const first = app.store.queueForemanMessage("turn-first", "Persist atomic completion");
      app.store.db.exec(`
        CREATE TRIGGER reject_done_event BEFORE INSERT ON business_events WHEN NEW.type='foreman.message.done'
        BEGIN SELECT RAISE(ABORT, 'cannot persist completion event'); END;
      `);
      await app.foreman.dispatch(first.id);
      expect(app.store.getForemanMessage(first.id)?.status).toBe("failed");
      expect(app.store.foremanSession(profile.id)).toBe(sessionId);
      expect(app.store.listTalkMessages()).toEqual([]);
      expect(app.events.after().map(({ type }) => type)).not.toContain("talk.foreman.replied");
      expect(terminalEvents).toEqual([]);

      app.store.db.exec("DROP TRIGGER reject_done_event");
      const second = app.store.queueForemanMessage("turn-second", "Persist a new turn");
      await app.foreman.dispatch(second.id);
      expect(app.store.getForemanMessage(second.id)?.status).toBe("done");
      expect(app.store.foremanSession(profile.id)).toBe(sessionId);
      expect(app.store.listTalkMessages()).toMatchObject([{ role: "foreman", body: "Fixture reply", metadata: { inbox_id: second.id } }]);
      expect(terminalEvents).toEqual(["talk.foreman.replied", "foreman.message.done"]);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("requeues stale Foreman claims during durable work recovery", () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
    try {
      const envelope = app.store.queueForemanMessage("stale-turn", "恢复这轮工作");
      expect(app.store.claimForemanMessage(envelope.id)?.status).toBe("claimed");
      app.store.db.query("UPDATE foreman_outbox SET claimed_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", envelope.id);
      app.recoverQueuedWork();
      expect(app.store.getForemanMessage(envelope.id)?.status).toBe("queued");
      expect(app.store.eventsAfter().map(({ type }) => type)).toContain("foreman.message.requeued");
    } finally {
      app.stop();
    }
  });

  test("durable recovery leaves a long running Foreman session with recent replies in place", async () => {
    const clock = new FakeClock();
    let launches = 0;
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", clock, foreman: {
      spawn: () => {
        launches++;
        clock.advance(86401);
        return fakeProcess([
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "核对完本轮原页和回执。" } }),
          JSON.stringify({ type: "turn.completed" }),
        ]);
      },
    } });
    try {
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const { id } = app.store.queueForemanMessage("long-running", "核对本轮结果");
      const observations: string[] = [];
      app.events.subscribe(({ type }) => {
        if (type !== "foreman.reply.delta") return;
        app.recoverQueuedWork();
        observations.push(app.store.getForemanMessage(id)!.status);
      });
      await app.foreman.dispatch(id);
      expect(observations).toEqual(["claimed"]);
      expect(app.store.getForemanMessage(id)?.status).toBe("done");
      expect(launches).toBe(1);
      expect(app.store.eventsAfter().some(event => event.type === "foreman.message.requeued")).toBe(false);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("long Foreman turns keep the current claim across activity and quiet tools until the worker stops renewing", () => {
    const clock = new FakeClock();
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", clock });
    try {
      const { id } = app.store.queueForemanMessage("long-turn", "跟进一轮业务验收");
      expect(app.store.claimForemanMessage(id, "current")?.status).toBe("claimed");
      const initial = clock.now().toISOString();
      clock.advance(901);
      expect(app.store.touchForemanClaim(id, "current", true)).toBe(true);
      const activeAt = clock.now().toISOString();
      app.recoverQueuedWork();
      expect(app.store.getForemanMessage(id)).toMatchObject({ status: "claimed", startedAt: initial, lastEventAt: activeAt });
      clock.advance(901);
      expect(app.store.touchForemanClaim(id, "current")).toBe(true);
      app.recoverQueuedWork();
      expect(app.store.getForemanMessage(id)).toMatchObject({
        status: "claimed", startedAt: initial, claimedAt: clock.now().toISOString(), lastEventAt: activeAt,
      });
      expect(app.store.eventsAfter().filter(event => event.type === "foreman.message.requeued")).toHaveLength(0);
      clock.advance(86401);
      app.recoverQueuedWork();
      expect(app.store.getForemanMessage(id)?.status).toBe("queued");
      expect(app.store.touchForemanClaim(id, "current")).toBe(false);
      app.recoverQueuedWork();
      expect(app.store.eventsAfter().filter(event => event.type === "foreman.message.requeued")).toHaveLength(1);
    } finally {
      app.stop();
    }
  });

  test("dispatches queued Foreman work immediately after configuring a profile", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", foreman: {
      spawn: () => fakeProcess([
        JSON.stringify({ type: "result", text: "已接管项目。" }),
      ]),
    } });
    try {
      const queued = app.store.queueForemanMessage("before-profile", "接管项目");
      const response = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "fixture", execution_mode: "native_host" }),
      }));
      expect(response.status).toBe(200);
      for (let attempt = 0; attempt < 40 && app.store.getForemanMessage(queued.id)?.status !== "done"; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(app.store.getForemanMessage(queued.id)?.status).toBe("done");
      expect(app.store.listTalkMessages()).toMatchObject([{ role: "foreman", body: "已接管项目。" }]);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("keeps thinking effort and context independent for Foreman and Operator profiles", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const configure = async (role: "foreman" | "operator", thinking_effort: string | undefined, context: number) => {
      const response = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: role === "foreman" ? "claude-code" : "codex", role, model: role === "foreman" ? "claude-opus-4-7" : "gpt-6.2-sol", thinking_effort, context, execution_mode: role === "foreman" ? "native_host" : undefined }),
      }));
      expect(response.status).toBe(200);
    };
    try {
      await configure("operator", "low", 64_000);
      await configure("foreman", "max", 256_000);
      let profiles = app.store.listHarnessProfiles();
      expect(profiles.some(({ role, thinkingEffort, contextTokens }) => role === "operator" && thinkingEffort === "low" && contextTokens === 64_000)).toBe(true);
      expect(profiles.some(({ role, thinkingEffort, contextTokens }) => role === "foreman" && thinkingEffort === "max" && contextTokens === 256_000)).toBe(true);

      await configure("operator", "high", 32_000);
      profiles = app.store.listHarnessProfiles();
      expect(profiles.some(({ role, thinkingEffort, contextTokens }) => role === "operator" && thinkingEffort === "high" && contextTokens === 32_000)).toBe(true);
      expect(profiles.some(({ role, thinkingEffort, contextTokens }) => role === "foreman" && thinkingEffort === "max" && contextTokens === 256_000)).toBe(true);
    } finally {
      app.stop();
    }
  });

  test("leaves new Harness profiles at model default", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const response = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "fixture", execution_mode: "native_host" }),
      }));
      expect(response.status).toBe(200);
      expect(app.store.listHarnessProfiles().find(({ role }) => role === "foreman")).toMatchObject({ thinkingEffort: undefined, contextTokens: 500_000 });
      const operator = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: "codex", role: "operator", model: "fixture" }),
      }));
      expect(operator.status).toBe(200);
      expect(app.store.listHarnessProfiles().find(({ role }) => role === "operator")).toMatchObject({ thinkingEffort: undefined, contextTokens: 256_000 });
    } finally {
      app.stop();
    }
  });

  test("blocks trusted Foreman work until a digest-pinned image is configured", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const queued = app.store.queueForemanMessage("trusted-before-image", "配置可信厂长");
      const response = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "fixture" }),
      }));
      expect(response.status).toBe(200);
      await app.foreman.dispatch(queued.id);
      expect(app.store.getForemanMessage(queued.id)).toMatchObject({ status: "queued", businessStatus: "blocked_environment" });
      expect(app.events.after().some(({ type, data }) => type === "foreman.runtime.blocked" && (data as { inboxId: string }).inboxId === queued.id)).toBe(true);
    } finally {
      await app.foreman.close();
      app.stop();
    }
  });

  test("reports a trusted Foreman without an image as waiting for runtime", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const configured = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: "codex", role: "foreman", model: "fixture", execution_mode: "trusted_container" }),
      }));
      expect(configured.status).toBe(200);
      const response = await app.fetch(new Request("http://localhost/api/web/talk", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "等待可信运行环境" }),
      }));
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ state: "waiting_foreman_runtime", setup_required: false, foremanTurn: { status: "queued", businessStatus: "not_started" } });
      expect(app.store.listHumanActionCards()).toEqual([]);
    } finally {
      app.stop();
    }
  });

  test("defaults a configured trusted Foreman to bridge networking", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const response = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "fixture", image: "registry.example/foreman@sha256:" + "a".repeat(64) }),
      }));
      expect(response.status).toBe(200);
      expect(app.store.listHarnessProfiles().find(({ role }) => role === "foreman")?.network).toBe("bridge");
    } finally {
      app.stop();
    }
  });

  test("keeps a trusted Foreman queued and marks the environment blocked when runtime readiness fails", async () => {
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: false, platform: "linux", executable: "fixture", reason: "runtime offline", machine: null, rootless: null }), ensureReady: async () => ({ available: false, platform: "linux", executable: "fixture", reason: "runtime offline", machine: null, rootless: null }) },
    });
    try {
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session", executionMode: "trusted_container", image: "registry.example/foreman@sha256:" + "a".repeat(64), network: "bridge" });
      const queued = app.store.queueForemanMessage("runtime-blocked", "继续执行");
      await app.foreman.dispatch(queued.id);
      expect(app.store.getForemanMessage(queued.id)).toMatchObject({ status: "queued", businessStatus: "blocked_environment", businessReason: "podman runtime unavailable: runtime offline" });
      expect(app.events.after().some(({ type, data }) => type === "foreman.runtime.blocked" && (data as { inboxId: string }).inboxId === queued.id)).toBe(true);
    } finally {
      app.stop();
    }
  });

  test("coalesces repeated Foreman runtime blocks across restart and retries the original turn once", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-blocks-"));
    const dbPath = join(root, "business.db");
    const clock = new FakeClock();
    let reason = "runtime offline";
    let probes = 0;
    let launched = 0;
    const health = async () => ({ available: !reason, platform: "linux", executable: "fixture", reason, machine: null, rootless: null });
    const open = () => createApp({
      storageRoot: root, dbPath, legacyPath: dbPath, clock, dispatchWork: false,
      runtime: { health, ensureReady: async () => { probes++; return health(); } },
      foreman: { spawn: () => {
        launched++;
        return fakeProcess([JSON.stringify({ type: "result", text: "complete" })]);
      } },
    });
    let app = open();
    try {
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
        executionMode: "trusted_container", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const { envelope: { id } } = app.store.enqueueForemanTalk({ body: "Retry the queued task" });
      const blocked = () => app.store.eventsAfter().filter(({ type }) => type === "foreman.runtime.blocked");
      const firstAt = clock.now().toISOString();
      for (let i = 0; i < 20; i++) {
        await app.foreman.dispatch(id);
        clock.advance(1);
      }
      expect(probes).toBe(20);
      expect(blocked()).toHaveLength(1);
      await app.shutdown();
      app = open();
      await app.foreman.dispatch(id);
      expect(blocked()).toHaveLength(1);
      expect(app.foreman.turnState(app.store.getForemanMessage(id)!)).toMatchObject({
        status: "queued", runtimeBlock: { count: 21, firstAt, lastAt: clock.now().toISOString(), executionMode: "trusted_container" },
      });
      reason = "image missing";
      await app.foreman.dispatch(id);
      await app.foreman.dispatch(id);
      expect(blocked()).toHaveLength(2);
      expect(launched).toBe(0);
      reason = "";
      await Promise.all([app.foreman.dispatch(id), app.foreman.dispatch(id)]);
      expect(launched).toBe(1);
      expect(app.store.getForemanMessage(id)?.status).toBe("done");
      app.store.appendForemanConversation(id, "Again");
      reason = "image missing";
      clock.advance(6);
      await app.foreman.dispatch(id);
      expect(blocked()).toHaveLength(3);
      expect(app.store.getForemanMessage(id)).toMatchObject({ status: "queued", runtimeBlock: { count: 24 } });
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
    }
  });

  test("keeps a disabled Foreman queued without probing host executables", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const which = Bun.which;
    Bun.which = (name) => ["deepseek-harness", "dsh-acp", "dsh"].includes(name) ? null : which(name);
    try {
      app.store.saveHarnessProfile({ runtime: "deepseek-harness", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const queued = app.store.queueForemanMessage("acp-turn", "使用 DeepSeek Harness");
      await app.foreman.dispatch(queued.id);
      await app.foreman.dispatch(queued.id);
      expect(app.store.eventsAfter().filter(({ type }) => type === "foreman.runtime.blocked")).toHaveLength(1);
      expect(app.store.getForemanMessage(queued.id)?.status).toBe("queued");
      expect(app.store.eventsAfter().some(({ type, data }) => type === "foreman.runtime.blocked" && JSON.stringify(data).includes("尚未启用"))).toBe(true);
    } finally {
      Bun.which = which;
      app.stop();
    }
  });

  test("preserves a failed Kimi ACP startup without launching a CLI", async () => {
    const cliArgv: string[][] = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      foreman: {
        acpSpawn: async () => ({
          stdout: new ReadableStream({ start(controller) { controller.close(); } }),
          kill() {},
        }),
        spawn: async (argv) => {
          cliArgv.push(argv);
          return fakeProcess([JSON.stringify({ type: "result", text: "Kimi CLI fallback 已完成" })]);
        },
      },
    });
    try {
      app.store.saveHarnessProfile({ runtime: "kimi-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      const queued = app.store.queueForemanMessage("kimi-fallback", "使用 Kimi 继续执行");
      await app.foreman.dispatch(queued.id);
      expect(app.store.getForemanMessage(queued.id)).toMatchObject({ status: "failed" });
      expect(cliArgv).toHaveLength(0);
    } finally {
      app.stop();
    }
  });
});
