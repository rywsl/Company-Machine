import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import type { ForemanEnvelope, TalkMessage } from "../src/models";
import { createUnitRunOwner } from "../src/unit-run-owner";
import { operatorSignalForTurn } from "../src/operator-signal";
import type { OfficialSpawn } from "../src/harness";
import { request as mailboxRequest } from "../src/legacy/factoryctl";
import type { ForemanPlan } from "../src/foreman-plans";
import { sqliteTalkInbox } from "../src/sqlite-business-indexes";

type Page = { items: Array<{ foremanTurn: ForemanEnvelope; message: TalkMessage; retryAvailable: boolean }>; nextCursor: string | null };
type Retry = { foremanTurn: ForemanEnvelope; message: TalkMessage; duplicate: boolean };
const path = "/api/web/foreman/cancelled";

test("named Foreman turns remain private across scoped chat, events, actions and controls", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-private-"));
    const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const previousCsrf = process.env.MAO_CSRF_TOKEN;
    const dbPath = join(root, "factory.db");
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath, legacyPath: dbPath, dispatchWork: false }) : undefined;
    const app = sync ?? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Visible" });
      const project = "createProject" in store ? await store.createProject({ name: "Project", businessSystemId: system.id })
        : await store.createIntake({ name: "Project", business_system_id: system.id });
      const scope = { business_system_id: system.id, project_id: project.id };
      sync?.store.db.exec(`
        CREATE TABLE IF NOT EXISTS agents (name TEXT PRIMARY KEY,state TEXT,updated_at TEXT);
        CREATE TABLE IF NOT EXISTS talk_messages (id TEXT PRIMARY KEY,role TEXT,kind TEXT,by_name TEXT,body TEXT,reply_state TEXT,
          in_reply_to TEXT,card_type TEXT,ref_kind TEXT,ref_id TEXT,card TEXT,mailbox_id TEXT,created_at TEXT);
        CREATE TABLE IF NOT EXISTS agent_messages (id TEXT PRIMARY KEY,agent TEXT,kind TEXT,source TEXT,body TEXT,state TEXT,
          turn TEXT,attempts INTEGER,not_before TEXT,created_at TEXT,updated_at TEXT);`);
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        owner: { role: "foreman", projects: [project.id] },
        reader: { role: "viewer", business_systems: [system.id] },
        worker: { role: "operator", business_systems: [system.id] },
        admin: { role: "admin" },
      });
      process.env.MAO_CSRF_TOKEN = "fixture-csrf";
      const request = (api: string, actor = "admin", body?: object) => app.fetch(new Request("http://remote.example/api/" + api, {
        method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000),
        headers: { authorization: "Bearer " + actor, "x-mao-csrf": "fixture-csrf", "content-type": "application/json",
          accept: api.startsWith("v1/events") ? "text/event-stream" : "application/json" },
      }));
      const created = await request("v1/foreman/sessions", "admin", { ...scope, name: "Private" });
      expect(created.status).toBe(201);
      const session = (await created.json()).id;
      const metadata = { ...scope, foreman_session_id: session };
      const { envelope: turn } = await store.enqueueForemanTalk({ body: "Private prompt", role: "user", metadata });
      await store.claimForemanMessage(turn.id, "author");
      await store.saveForemanPlan(turn.id, "author", { body: "Private plan", entries: [], status: "ready", nativeReview: false });
      await store.appendEvent("foreman.reply.delta", { inboxId: turn.id, text: "Private reply", projectId: project.id });
      await store.completeForemanMessage(turn.id, "author");
      const card = await store.createHumanActionCard({ kind: "foreman_question", title: "Private question", summary: "Private summary",
        sourceRef: turn.id, idempotencyKey: turn.id, businessSystemId: system.id, projectId: project.id });
      const queued = (await store.enqueueForemanTalk({ body: "Private queued", role: "user", metadata })).envelope.id;
      const cancelled = (await store.enqueueForemanTalk({ body: "Private cancelled", role: "user", metadata })).envelope.id;
      if ("cancelForemanTurn" in store) store.cancelForemanTurn(cancelled, "queued");
      else await store.cancelForemanMessage(cancelled);
      await store.enqueueForemanTalk({ body: "Public prompt", role: "user", metadata: scope });
      if (sync) {
        const legacy = sync.store.db.query<{body: string}>("SELECT body FROM agent_messages WHERE kind='talk'").all();
        expect(legacy.map(row => JSON.parse(row.body).text)).toEqual(["Public prompt"]);
      }
      expect(await (await request("v1/foreman/sessions/" + session)).text()).toContain("Private prompt");
      expect(await (await request("v1/human-actions")).text()).toContain("Private question");
      expect(await (await request("web/foreman/history")).text()).not.toContain("Private");
      for (const actor of ["owner", "reader", "worker"]) {
        for (const api of ["web/bootstrap", "web/foreman/history", "web/foreman/cancelled", "web/logs",
          "web/foreman/timeline?inboxId=" + turn.id, "v1/human-actions", ...(actor === "owner" ? ["web/talk"] : [])]) {
          const response = await request(api, actor);
          expect(response.status).toBe(200);
          const body = await response.text();
          expect(body).not.toContain("Private");
          expect(body).not.toContain(session);
          if (api === "web/foreman/history" || api === "web/talk") expect(body).toContain("Public prompt");
        }
        const stream = await request("v1/events?event_types=talk.message.created,foreman.plan.updated,foreman.reply.delta", actor);
        expect(stream.status).toBe(200);
        const reader = stream.body!.getReader();
        let events = "";
        try {
          while (!events.includes("Public prompt")) {
            const frame = await reader.read();
            if (frame.done) break;
            events += new TextDecoder().decode(frame.value);
          }
        } finally { await reader.cancel(); }
        expect(events).toContain("Public prompt");
        expect(events).not.toContain("Private");
        for (const action of ["pause", "resume", "cancel"]) {
          expect((await request("v1/foreman/inbox/" + queued + "/" + action, actor, {})).status).toBe(403);
        }
        expect((await request("web/foreman/cancelled/" + cancelled + "/retry", actor, {})).status).toBe(403);
        expect((await request("v1/human-actions/" + card.id + "/claim", actor, {})).ok).toBe(false);
      }
      expect((await store.getForemanMessage(queued))?.status).toBe("queued");
      expect((await store.listHumanActionCards()).find(item => item.id === card.id)?.status).toBe("open");
    } finally {
      if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
      if (previousCsrf === undefined) delete process.env.MAO_CSRF_TOKEN;
      else process.env.MAO_CSRF_TOKEN = previousCsrf;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

test("Foreman history pages all scoped conversations with their replies and linked plan execution", { timeout: 30_000 }, async () => {
  type History = Page["items"][number] & { messages: TalkMessage[]; plan?: ForemanPlan; executionTurn?: ForemanEnvelope };
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-history-"));
    const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const app = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Visible" });
      const project = async (name: string) => "createProject" in store
        ? store.createProject({ name, businessSystemId: system.id })
        : store.createIntake({ name, business_system_id: system.id });
      const a = await project("A");
      const b = await project("B");
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        owner: { role: "foreman", projects: [a.id] },
        reader: { role: "viewer", projects: [a.id] },
        admin: { role: "admin" },
      });
      const get = (params = "", actor = "owner") => app.fetch(new Request("http://remote.example/api/web/foreman/history?" + params,
        { headers: { authorization: "Bearer " + actor } }));
      const page = async (params = "", actor = "owner") => {
        const result = await get(params, actor);
        expect(result.status).toBe(200);
        return result.json() as Promise<{ items: History[]; nextCursor: string | null }>;
      };
      const enqueue = async (body: string, projectId = a.id) => (await store.enqueueForemanTalk({
        role: "user", body, metadata: { business_system_id: system.id, project_id: projectId },
      })).envelope.id;
      const old = await enqueue("Older than a day");
      const failed = await enqueue("Failed");
      const paused = await enqueue("Paused");
      const plan = await enqueue("Make a plan");
      await store.claimForemanMessage(plan, "author");
      await store.saveForemanPlan(plan, "author", { body: "The plan", entries: [], status: "ready", nativeReview: false });
      await store.completeForemanMessage(plan, "author");
      const ordinary = await enqueue("In between");
      await store.appendForemanConversation(ordinary, "More detail");
      const approval = await store.executeForemanPlan(plan, 1);
      if (approval.code !== 200 || !approval.queued) throw new Error("missing plan execution");
      const execution = approval.queued.envelope.id;
      await store.claimForemanMessage(execution, "execute");
      if ("finishForemanTurn" in store) {
        store.finishForemanTurn(execution, { reply: { body: "Executed", metadata: {} }, claimToken: "execute" });
        store.cancelForemanTurn(old, "queued");
        store.pauseForemanTurn(paused, "queued");
        store.claimForemanMessage(failed, "failure");
        store.failForemanMessage(failed, { sessionId: "fixture", harness: "codex", reason: "failed" }, "failure");
      } else {
        await store.replyForemanMessage(execution, "Executed", {}, "execute");
        await store.cancelForemanMessage(old);
        await store.pauseForemanMessage(paused);
        await store.claimForemanMessage(failed, "failure");
        await store.failForemanMessage(failed, "failed", "failure");
      }
      const hour = 3_600_000;
      const time = (hours: number) => new Date(store.clock.now().getTime() - hours * hour).toISOString();
      await store.db.query("UPDATE foreman_outbox SET completed_at=?,created_at=? WHERE id=?").run(time(47), time(48), old);
      await store.db.query("UPDATE foreman_outbox SET created_at=? WHERE id IN (?,?)").run(time(4), failed, paused);
      await store.db.query("UPDATE foreman_outbox SET created_at=? WHERE id=?").run(time(2), plan);
      const insert = store.db.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,'foreman',?,?,?)");
      await insert.run("old-reply", "Legacy reply", JSON.stringify({ turn_id: old }), time(46));
      await insert.run("foreign-reply", "Other project", JSON.stringify({ inbox_id: old, project_id: b.id }), time(45));
      await insert.run("late-reply", "Later update", JSON.stringify({ inbox_id: plan }), time(-1));
      // More than one source batch and the ordinary bootstrap window are invisible.
      for (let i = 0; i < 85; i++) await enqueue("Private", b.id);
      const scope = "business_system_id=" + system.id + "&project_id=" + a.id;
      const seen: History[] = [];
      let cursor: string | null = null;
      do {
        const result = await page(scope + "&limit=1" + (cursor ? "&cursor=" + cursor : ""));
        expect(result.items).toHaveLength(1);
        seen.push(...result.items);
        expect(seen.length).toBeLessThanOrEqual(5);
        cursor = result.nextCursor;
      } while (cursor);
      expect(seen.map(item => item.foremanTurn.id)).toEqual([ordinary, plan, ...[failed, paused].sort().reverse(), old]);
      expect(seen[0].messages.map(m => m.body)).toEqual(["In between", "More detail"]);
      expect(seen[0].messages.every(m => m.metadata.inbox_id === ordinary)).toBe(true);
      expect(seen[1]).toMatchObject({ plan: { inboxId: plan, body: "The plan", executionInboxId: execution },
        executionTurn: { id: execution, status: "done" }, message: { body: "Make a plan" } });
      expect(seen[1].messages.map(m => m.metadata.inbox_id)).toEqual([plan, execution, execution, plan]);
      expect(seen[1].messages.slice(-2).map(m => m.body)).toEqual(["Executed", "Later update"]);
      expect(seen[4]).toMatchObject({ retryAvailable: true, foremanTurn: { status: "cancelled" } });
      expect(seen[4].messages.map(m => m.body)).toEqual(["Older than a day", "Legacy reply"]);
      expect(seen[4].messages[1].metadata.inbox_id).toBe(old);
      expect(JSON.stringify(seen)).not.toContain("Private");
      for (const item of seen) expect(item.foremanTurn).not.toHaveProperty("text");
      expect((await page("", "reader")).items.map(item => item.retryAvailable)).toEqual([false, false, false, false, false]);
      expect((await page("limit=100", "admin")).items).toHaveLength(90);
      expect((await get("project_id=" + b.id)).status).toBe(403);
      expect((await get("cursor=not-a-cursor")).status).toBe(400);
      const explain = async (sql: string, ...params: string[]) => (await store.db.query<{ detail: string }>(
        "EXPLAIN QUERY PLAN " + sql).all(...params)).map(row => row.detail).join("\n");
      expect(await explain("SELECT id FROM foreman_outbox WHERE (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT 30", time(1), old))
        .toContain("foreman_outbox_history");
      expect(await explain(`SELECT id FROM business_talk_messages WHERE ${sqliteTalkInbox} IN (?,?)`, ordinary, plan))
        .toContain("business_talk_history_inbox");
    } finally {
      if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

test("cancelling a Foreman wait revokes old claims and retries the same question or permission in a new inbox", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) for (const scenario of ["question", "permission", "capability", "paused-capability"]) {
    const permission = scenario !== "question";
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-cancel-wait-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    const api = mode === "sync" ? "/api/v1" : "/api/async";
    const post = (url: string, body = {}) => app.fetch(new Request("http://localhost" + url,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Handoff" });
      const unit = await store.createBusinessUnit({ id: "op", name: "Operator", businessSystemId: system.id,
        kind: "operator", status: "ready", metadata: {} });
      const run = sync ? sync.store.createBusinessRun(system.id, "manual", {}, [], true)!
        : await (await async!.store).createBusinessRun({ businessSystemId: system.id });
      const owner = createUnitRunOwner();
      const attempt = sync ? sync.store.claimUnitRun(run.id, unit.id, "operator", owner)!
        : (await (await async!.store).claimUnitRun(run.id, unit.id, owner.token))!;
      const options = [{ value: "USD", label: "Dollar" }, { value: "EUR", label: "Euro" }];
      const input = operatorSignalForTurn(unit, attempt, "harness", permission
        ? { kind: "permission_request", summary: "Source write", permission_request: { sourceWrite: true } }
        : { kind: "question", summary: "Currency?", options, allow_custom: false });
      const pending = sync ? sync.store.waitForOperatorPermission(input, [], owner.token)!
        : await (await async!.store).recordOperatorSignalAndWake(input, owner.token, "waiting-foreman-action");
      const signalId = String(pending.signal.id);
      const original = pending.envelope!.id;
      const act = async (inboxId: string, token: string) => {
        expect(await store.claimForemanMessage(inboxId, token)).toBeDefined();
        if (permission) await store.prepareCapabilityResolution({ businessSystemId: system.id, targetId: unit.id,
          signalId, unitRunId: attempt.id, grant: { sourceWrite: true } });
        await store.pauseForForemanQuestion(inboxId, token, {
          requestId: "clarify", summary: "Currency?", options, allowCustomInput: false, ...(!permission && { signalId }),
        }, system.id, undefined, { profileId: "foreman", sessionId: "old-session" });
        const cards = (await store.listHumanActionCards()).filter(card => card.status === "open");
        expect(cards).toHaveLength(permission ? 2 : 1);
        const [claimed, queued] = await Promise.all([
          Promise.all(cards.map(async card => (await store.claimHumanActionCard(card.id, "tester"))!)),
          store.listQueuedForemanMessageIds(),
        ]);
        expect(queued).not.toContain(inboxId);
        expect(claimed.every(card => card?.status === "claimed")).toBe(true);
        return claimed;
      };
      const cancelAndRetry = async (inboxId: string) => {
        const cancel = await post(api + "/foreman/inbox/" + inboxId + "/cancel");
        expect(cancel.status).toBe(200);
        const result = await cancel.json() as { retryAvailable: boolean; retryPath: string };
        expect(result).toMatchObject({ retryAvailable: true, retryPath: path + "/" + inboxId + "/retry" });
        expect((await store.getUnitRun(run.id, attempt.id))?.status).toBe("waiting_resources");
        if (sync) expect(sync.store.foremanSession("foreman")).toBeUndefined();
        const reply = await post(result.retryPath);
        expect(reply.status).toBe(202);
        const next = (await reply.json() as Retry).foremanTurn.id;
        expect(next).not.toBe(inboxId);
        expect((await post(result.retryPath)).status).toBe(200);
        expect(await store.getActionRequest("action:" + signalId)).toMatchObject({ status: "open", foremanInboxId: next });
        expect(await store.getActionReceipt("action:" + signalId)).toBeUndefined();
        expect(await store.getUnitRun(run.id, attempt.id)).toMatchObject({ attempt: 1, status: "waiting_resources", error: "waiting-foreman-action" });
        return next;
      };
      const oldCards = await act(original, "first");
      if (async && permission) {
        for (const [id, status] of [["permission", "needs_human"], ["other", "applied"]]) {
          await store.db.query("INSERT INTO foreman_mailbox_receipts(message_id,request_id,digest,reply) VALUES (?,?,?,?)")
            .run(original, id, "digest", JSON.stringify({ ok: true, result: { status, actionRequestId: "action:" + signalId } }));
        }
      }
      if (scenario === "paused-capability") await store.pauseBusinessRun(run.id);
      const next = await cancelAndRetry(original);
      if (async && permission) {
        expect(await store.db.query("SELECT request_id FROM foreman_mailbox_receipts WHERE message_id=?").all(next)).toEqual([{ request_id: "other" }]);
      }
      const fresh = await act(next, "second");
      for (const card of oldCards) {
        expect(fresh.some(current => current.id === card.id)).toBe(false);
        const previous = (await store.listHumanActionCards()).find(item => item.id === card.id);
        expect(previous?.status).toBe("cancelled");
        expect(previous?.claimToken).toBeUndefined();
        const answer = card.kind === "foreman_question" ? { action: "select", value: "EUR" } : { action: "deny_and_adapt_operator" };
        expect((await post(api + "/human-actions/" + card.id + "/answer", { claim_token: card.claimToken, answer })).status).toBe(409);
      }
      expect((await store.getUnitRun(run.id, attempt.id))?.status).toBe("waiting_resources");
      const capability = scenario === "capability" || scenario === "paused-capability";
      if (capability) {
        const card = fresh.find(item => item.kind === "capability_resolution")!;
        const answer = { action: "narrow_grant", grant: {} };
        const current = () => post(api + "/human-actions/" + card.id + "/answer", { claim_token: card.claimToken, answer });
        expect((await post(api + "/human-actions/" + card.id + "/answer", { claim_token: "stale", answer })).status).toBe(409);
        expect(await store.getUnitRun(run.id, attempt.id)).toMatchObject({ status: "waiting_resources", error: "SANDBOX_GRANT_UNSUPPORTED" });
        expect((await current()).status).toBe(200);
        expect((await current()).status).toBe(200);
        expect((await store.listOperatorSignals(system.id)).find(item => item.id === signalId)?.status).toBe("resolved");
        if (scenario === "paused-capability") {
          expect((await store.getBusinessRun(run.id))?.status).toBe("paused");
          expect((await store.getUnitRun(run.id, attempt.id))?.status).toBe("paused");
          await store.resumeBusinessRun(run.id);
        }
      } else if (permission) {
        const current = await cancelAndRetry(next);
        await store.claimForemanMessage(current, "third");
        const respond = (inboxId: string) => store.respondToOperatorPermission({ signalId, inboxId, businessSystemId: system.id,
          runId: run.id, unitRunId: attempt.id, decision: "revise", reason: "Use workspace", nextStep: "Write a copy" });
        expect(await respond(original)).toBeUndefined();
        expect(await respond(current)).toMatchObject({ resumed: true });
        expect(await store.getOperatorPermissionFeedback(attempt.id)).toMatchObject([{ signalId, decision: "revise" }]);
      } else {
        const [card] = fresh;
        expect((await post(api + "/human-actions/" + card.id + "/answer", {
          claim_token: card.claimToken, answer: { action: "select", value: "USD" },
        })).status).toBe(200);
        expect(await store.getOperatorQuestionAnswers(attempt.id, 1)).toMatchObject([{ signalId, answer: "USD" }]);
      }
      expect(await store.getUnitRun(run.id, attempt.id)).toMatchObject({ attempt: 1, status: "queued" });
      expect(await store.getActionReceipt("action:" + signalId)).toMatchObject({ outcome: capability ? "applied" : "returned" });
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} continues a failed Foreman session from the conversation`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-continue-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const queued = await store.enqueueForemanTalk({ role: "user", body: "继续这个会话", metadata: {} });
      if (sync) {
        sync.store.claimForemanMessage(queued.envelope.id, "failed-claim");
        sync.store.failForemanMessage(queued.envelope.id, { sessionId: "fixture-session", harness: "codex", reason: "stream disconnected before completion" }, "failed-claim");
      } else {
        await store.claimForemanMessage(queued.envelope.id, "failed-claim");
        await (await async!.store).failForemanMessage(queued.envelope.id, "stream disconnected before completion", "failed-claim", true);
      }
      const response = await app.fetch(new Request(`http://localhost/api/web/foreman/inbox/${queued.envelope.id}/continue`, { method: "POST" }));
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({
        foremanTurn: { id: queued.envelope.id, status: "queued" },
        message: { id: queued.message.id, body: queued.message.body },
      });
      expect(await store.getForemanMessage(queued.envelope.id)).toMatchObject({ status: "queued", text: "continue" });
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test(`${mode} pages recent cancellations by completion time and retries once at the queue tail`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-cancelled-"));
    const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const previousCsrf = process.env.MAO_CSRF_TOKEN;
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Visible" });
      const privateSystem = await store.createBusinessSystem({ name: "Outside scope" });
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        owner: { role: "foreman", business_systems: [system.id] },
        reader: { role: "viewer", business_systems: [system.id] },
      });
      process.env.MAO_CSRF_TOKEN = "fixture-csrf";
      const fetch = (method: string, url: string, actor = "owner") => app.fetch(new Request("http://remote.example" + url, {
        method, headers: { authorization: "Bearer " + actor, "x-mao-csrf": "fixture-csrf" },
      }));
      const enqueue = (body: string, scope = system.id) => store.enqueueForemanTalk(
        { body, role: "user", metadata: { business_system_id: scope, foreman_mode: "plan" } });
      const cancel = async (id: string) => sync ? sync.store.cancelForemanTurn(id, "queued") : (await async!.store).cancelForemanMessage(id);
      const first = await enqueue("Original user intent");
      const second = await enqueue("Second cancellation");
      const expired = await enqueue("Outside the time window");
      const hidden = await enqueue("Outside the scope", privateSystem.id);
      for (const item of [first, second, expired, hidden]) expect(await cancel(item.envelope.id)).toBeDefined();
      const now = store.clock.now().getTime();
      const time = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
      const dates = store.db.query("UPDATE foreman_outbox SET created_at=?,completed_at=? WHERE id=?");
      await dates.run(time(72), time(0.25), first.envelope.id);
      await dates.run(time(2), time(1), second.envelope.id);
      await dates.run(time(48), time(25), expired.envelope.id);
      const queued = await enqueue("Already waiting");
      const scoped = path + "?business_system_id=" + system.id;
      const head = await (await fetch("GET", scoped + "&limit=1")).json() as Page;
      expect(head.items.map(({ foremanTurn }) => foremanTurn.id)).toEqual([first.envelope.id]);
      expect(head.nextCursor).toBeTruthy();
      const tail = await (await fetch("GET", scoped + "&limit=1&cursor=" + head.nextCursor)).json() as Page;
      expect(tail.items.map(({ foremanTurn }) => foremanTurn.id)).toEqual([second.envelope.id]);
      expect(tail.nextCursor).toBeNull();
      expect((await fetch("GET", path + "?cursor=malformed")).status).toBe(400);
      const readonly = await (await fetch("GET", scoped, "reader")).json() as Page;
      expect(readonly.items.map(({ retryAvailable }) => retryAvailable)).toEqual([false, false]);
      const retryPath = path + "/" + first.envelope.id + "/retry";
      expect((await fetch("POST", retryPath, "reader")).status).toBe(403);
      expect((await fetch("POST", path + "/" + hidden.envelope.id + "/retry")).status).toBe(403);
      const responses = await Promise.all([fetch("POST", retryPath), fetch("POST", retryPath)]);
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 202]);
      const outcomes = await Promise.all(responses.map(response => response.json() as Promise<Retry>));
      expect(outcomes[0].foremanTurn.id).toBe(outcomes[1].foremanTurn.id);
      expect(outcomes[0].message).toMatchObject({ body: first.message.body, role: "user", metadata: {
        business_system_id: system.id, foreman_mode: "plan", previous_inbox_id: first.envelope.id,
      } });
      expect(await store.listQueuedForemanMessageIds()).toEqual([queued.envelope.id, outcomes[0].foremanTurn.id]);
      expect((await store.getForemanMessage(first.envelope.id))?.status).toBe("cancelled");
      expect((await store.getForemanMessage(expired.envelope.id))?.status).toBe("cancelled");
      expect((await (await fetch("GET", scoped)).json() as Page).items[0].retryAvailable).toBe(false);
    } finally {
      await app.shutdown();
      if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
      if (previousCsrf === undefined) delete process.env.MAO_CSRF_TOKEN;
      else process.env.MAO_CSRF_TOKEN = previousCsrf;
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test(`${mode} reconnects only current faults and preserves the completed run on result notification retry`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-cancelled-fault-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Fault fixture" });
      await store.createBusinessUnit({ id: "operator", name: "Operator", businessSystemId: system.id,
        kind: "operator", status: "ready", metadata: {} });
      const createRun = async () => {
        const run = sync ? sync.store.createBusinessRun(system.id, "test")!
          : await (await async!.store).createBusinessRun({ businessSystemId: system.id, dispatch: false });
        return { run, unit: (await store.listUnitRuns(run.id))[0] };
      };
      const fail = async (id: string) => sync ? sync.store.completeUnitRun(id, "failed", [], "SESSION_TIMEOUT")
        : (await async!.store).completeUnitRun(id, "failed", [], "SESSION_TIMEOUT");
      const cancel = async (id: string) => sync ? sync.store.cancelForemanTurn(id, "queued")
        : (await async!.store).cancelForemanMessage(id);
      const retry = (id: string) => app.fetch(new Request("http://localhost" + path + "/" + id + "/retry", { method: "POST" }));
      const readSignal = async (runId: string) => (await store.db.query<{ id: string; foreman_inbox_id: string; status: string }>(
        "SELECT id,foreman_inbox_id,status FROM operator_foreman_signals WHERE run_id=?",
      ).get(runId))!;
      const current = await createRun();
      await fail(current.unit.id);
      const original = await readSignal(current.run.id);
      const inboxId = original.foreman_inbox_id;
      expect(await cancel(inboxId)).toBeDefined();
      const response = await retry(inboxId);
      expect(response.status).toBe(202);
      const next = await response.json() as Retry;
      expect(next.message.metadata).toMatchObject({ signal_id: original.id, run_id: current.run.id, unit_run_id: current.unit.id });
      expect(await readSignal(current.run.id)).toMatchObject({ id: original.id, foreman_inbox_id: next.foremanTurn.id, status: "queued" });
      expect(await store.getActionRequest("action:" + original.id)).toMatchObject({ status: "open", foremanInboxId: next.foremanTurn.id });
      expect(await store.getUnitRun(current.run.id, current.unit.id)).toMatchObject({ status: "failed", attempt: 1 });

      const stale = await createRun();
      await fail(stale.unit.id);
      const staleInbox = (await readSignal(stale.run.id)).foreman_inbox_id;
      await cancel(staleInbox);
      await store.db.query("UPDATE unit_runs SET attempt=2 WHERE id=?").run(stale.unit.id);
      const rejected = await retry(staleInbox);
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: "FOREMAN_RETRY_SOURCE_INACTIVE" });

      const complete = await createRun();
      if (sync) sync.store.completeUnitRun(complete.unit.id, "completed", ["material://output"]);
      else await (await async!.store).completeUnitRun(complete.unit.id, "completed", ["material://output"]);
      const notification = await store.enqueueForemanTalk({ role: "system", body: "Run finished",
        metadata: { kind: "run_result", run_id: complete.run.id, status: "completed", business_system_id: system.id } });
      await cancel(notification.envelope.id);
      const result = await retry(notification.envelope.id);
      expect(result.status).toBe(202);
      const restored = await result.json() as Retry;
      expect(restored.message).toMatchObject({ role: "system", metadata: { kind: "run_result", run_id: complete.run.id } });
      if (async) expect(await (await async.store).isForemanRunResult(restored.foremanTurn.id)).toBe(true);
      expect((await store.getBusinessRun(complete.run.id))?.status).toBe("completed");
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test(`${mode} retries a result notification through its original run's read-only mailbox`, { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-cancelled-result-"));
    let runId = "";
    let systemId = "";
    let resolveReceipt!: (value: { read: unknown; write: unknown }) => void;
    const receipts = new Promise<{ read: unknown; write: unknown }>((resolve) => { resolveReceipt = resolve; });
    const spawn: OfficialSpawn = async (_, options) => {
      expect(options.foremanWorkspace).toBeUndefined();
      const ctl = options.foremanMailbox!;
      const write = await mailboxRequest("business.conversion", { systemId, kind: "test", summary: "Disallowed write" }, { ctl });
      const read = await mailboxRequest("business.run.show", { runId }, { ctl });
      resolveReceipt({ read, write });
      const output = JSON.stringify({ type: "result", result: "Run checked" }) + "\n";
      return { stdout: new Blob([output]).stream(), exited: Promise.resolve(0), kill() {} };
    };
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: process.platform, executable: "fixture", machine: null, rootless: true }) },
      foreman: { spawn },
    }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn,
    }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      systemId = (await store.createBusinessSystem({ name: "Result fixture" })).id;
      await store.createBusinessUnit({ id: "operator", name: "Operator", businessSystemId: systemId,
        kind: "operator", status: "ready", metadata: {} });
      const run = sync ? sync.store.createBusinessRun(systemId, "fixture")!
        : await (await async!.store).createBusinessRun({ businessSystemId: systemId, dispatch: false });
      runId = run.id;
      const [unit] = await store.listUnitRuns(run.id);
      if (sync) sync.store.completeUnitRun(unit.id, "completed", ["material://output"]);
      else await (await async!.store).completeUnitRun(unit.id, "completed", ["material://output"]);
      const notification = await store.enqueueForemanTalk({ role: "system", body: "Run completed",
        metadata: { kind: "run_result", run_id: runId, status: "completed", business_system_id: systemId } });
      if (sync) sync.store.cancelForemanTurn(notification.envelope.id, "queued");
      else await (await async!.store).cancelForemanMessage(notification.envelope.id);
      const image = "fixture/foreman@sha256:" + "1".repeat(64);
      if (sync) sync.store.saveHarnessProfile({ role: "foreman", runtime: "codex", model: "fixture", baseUrl: "", mode: "session", executionMode: "trusted_container", image });
      else await (await async!.store).saveHarnessProfile({ role: "foreman", runtime: "codex", model: "fixture", execution_mode: "trusted_container", image });
      const response = await app.fetch(new Request("http://localhost" + path + "/" + notification.envelope.id + "/retry", { method: "POST" }));
      expect(response.status).toBe(202);
      const retry = await response.json() as Retry;
      if (sync) await sync.foreman.dispatch(retry.foremanTurn.id);
      expect(await receipts).toMatchObject({ read: { ok: true }, write: { ok: false, error: { code: "FOREMAN_MAILBOX_READ_ONLY" } } });
      expect((await store.getBusinessRun(runId))?.status).toBe("completed");
      expect(await store.listBusinessConversions(systemId)).toHaveLength(0);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
