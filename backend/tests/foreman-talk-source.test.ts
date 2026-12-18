import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import { restoreForemanTalkSources } from "../src/foreman-talk-source";
import { runRecoveryWindow } from "../src/web-run-recovery";
import type { TalkMessage } from "../src/models";

for (const mode of ["sync", "async"] as const) {
  test(`${mode} paused Foreman turns remain visible with their timeline`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-talk-paused-turn-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const queued = await store.enqueueForemanTalk({ role: "user", body: "Paused plan", metadata: {} });
      await store.claimForemanMessage(queued.envelope.id, "pause-claim");
      await store.appendEvent("foreman.session.tool.finished", {
        inboxId: queued.envelope.id, toolName: "Read", toolCallId: "read-1", toolStatus: "completed",
        detail: { input: { path: "plan.md" }, output: "plan details" },
      });
      if (sync) {
        expect(sync.store.pauseForemanTurn(queued.envelope.id, "claimed", "pause-claim")?.foremanTurn.status).toBe("paused");
      } else {
        expect((await (await async!.store).pauseForemanMessage(queued.envelope.id))?.status).toBe("paused");
      }
      const bootstrap = await app.fetch(new Request("http://localhost/api/web/bootstrap"));
      expect(bootstrap.status).toBe(200);
      const result = await bootstrap.json() as { talk: TalkMessage[]; foremanTurns: Array<{ id: string; status: string }> };
      expect(result.talk.find(({ id }) => id === queued.message.id)).toMatchObject({ id: queued.message.id, body: "Paused plan" });
      expect(result.foremanTurns.find(({ id }) => id === queued.envelope.id)).toMatchObject({ id: queued.envelope.id, status: "paused" });
      const timeline = await app.fetch(new Request(`http://localhost/api/web/foreman/timeline?inboxId=${queued.envelope.id}`));
      const timelineItems = (await timeline.json() as { items: Array<{ data: Record<string, unknown> }> }).items;
      expect(timelineItems.find(({ data }) => data.toolCallId === "read-1")).toMatchObject({
        data: { toolCallId: "read-1", detail: { output: "plan details" } },
      });
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test(`${mode} cancelled sources and replies do not consume the ordinary talk window`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-talk-cancelled-window-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "History fixture" });
      const metadata = { business_system_id: system.id };
      const keep = await store.enqueueForemanTalk({ role: "user", body: "Keep this source", metadata });
      await store.claimForemanMessage(keep.envelope.id, "keep-turn");
      if (sync) sync.store.finishForemanTurn(keep.envelope.id, {
        claimToken: "keep-turn", reply: { body: "Keep this reply", metadata: {} },
      });
      else await (await async!.store).replyForemanMessage(keep.envelope.id, "Keep this reply", {}, "keep-turn");

      const cancelled = await store.enqueueForemanTalk({ role: "user", body: "Cancelled source", metadata });
      const request = (path: string, method = "GET") => app.fetch(new Request("http://localhost" + path, { method }));
      expect((await request(`/api/v1/foreman/inbox/${cancelled.envelope.id}/cancel`, "POST")).status).toBe(200);
      const recent = "2099-01-01T00:00:00.000Z";
      // The authoritative turn still identifies older source records without inbox metadata.
      await store.db.query("UPDATE business_talk_messages SET metadata=?,created_at=? WHERE id=?")
        .run(JSON.stringify(metadata), recent, cancelled.message.id);
      const cancelledReplies = Array.from({ length: 324 }, (_, index) => [
        "cancelled-reply-" + index, "foreman", "Cancelled reply",
        JSON.stringify({ ...metadata, [index % 2 ? "inbox_id" : "turn_id"]: cancelled.envelope.id }), recent,
      ]);
      for (let offset = 0; offset < cancelledReplies.length; offset += 60) {
        const rows = cancelledReplies.slice(offset, offset + 60);
        await store.db.query(`INSERT INTO business_talk_messages(id,role,body,metadata,created_at)
          VALUES ${rows.map(() => "(?,?,?,?,?)").join(",")}`).run(...rows.flat());
      }
      if (sync) {
        sync.store.db.exec("CREATE TABLE IF NOT EXISTS talk_messages (id TEXT, role TEXT, body TEXT, card TEXT, created_at TEXT)");
        sync.store.db.query("INSERT INTO talk_messages(id,role,body,card,created_at) VALUES (?,?,?,?,?)")
          .run(cancelled.message.id, "human", "Cancelled legacy copy", "{}", recent);
      }
      for (const scope of ["", "&business_system_id=" + encodeURIComponent(system.id)]) {
        const talk = await request("/api/web/talk?limit=1" + scope);
        expect(talk.status).toBe(200);
        expect((await talk.json() as TalkMessage[]).map(({ body }) => body)).toEqual(["Keep this reply"]);
        const bootstrap = await request("/api/web/bootstrap" + (scope ? "?" + scope.slice(1) : ""));
        expect(bootstrap.status).toBe(200);
        const result = await bootstrap.json() as { talk: TalkMessage[]; foremanTurns: Array<{ id: string }> };
        expect(result.talk.map(({ body }) => body)).toEqual(["Keep this source", "Keep this reply"]);
        expect(result.foremanTurns.map(({ id }) => id)).toEqual([keep.envelope.id]);
      }
      const raw = await store.listTalkMessages();
      expect(raw.some(({ id }) => id === cancelled.message.id)).toBe(true);
      const legacyReply = raw.find(({ id }) => id === "cancelled-reply-0")!;
      expect(legacyReply.metadata.turn_id).toBe(cancelled.envelope.id);
      const restored = await restoreForemanTalkSources(store.db, [legacyReply], () => true);
      expect(restored.map(({ id }) => id)).not.toContain(cancelled.message.id);
      const history = await request("/api/web/foreman/cancelled");
      expect(history.status).toBe(200);
      expect((await history.json()).items).toMatchObject([{
        foremanTurn: { id: cancelled.envelope.id, status: "cancelled" },
        message: { id: cancelled.message.id, body: "Cancelled source" },
      }]);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test(`${mode} Foreman talk projects the names of the authorized trigger source in history and SSE`, { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-talk-trigger-"));
    const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Production line" });
      const projects: Array<{ id: string; name: string }> = [];
      for (const name of ["Shipping", "Billing"]) {
        projects.push(sync ? sync.store.createIntake({ name, business_system_id: system.id })
          : await (await async!.store).createProject({ name, businessSystemId: system.id }));
      }
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ reader: { role: "foreman", projects: [projects[1].id] } });
      for (const [index, project] of projects.entries()) {
        await store.createBusinessUnit({ id: "named-operator-" + index, name: "Operator for " + project.name,
          businessSystemId: system.id, projectId: project.id, kind: "operator", status: "ready", metadata: {} });
      }
      const run = sync ? sync.store.createBusinessRun(system.id, "test")! : await (await async!.store).createBusinessRun({ businessSystemId: system.id, dispatch: false });
      const units = await store.listUnitRuns(run.id);
      const cursor = await store.latestEventSequence();
      for (const [index, project] of projects.entries()) {
        const unit = units.find(({ unitId }) => unitId === "named-operator-" + index)!;
        const input = { runId: run.id, unitRunId: unit.id, unitId: unit.unitId, businessSystemId: system.id, projectId: project.id,
          kind: "question" as const, severity: "info" as const,
          source: "script" as const, summary: "Operator sent a question", refs: [], requiresAction: true, dedupeKey: unit.id };
        if (sync) sync.store.enqueueOperatorSignal(input);
        else await (await async!.store).recordOperatorSignalAndWake(input);
      }
      const result = await store.enqueueForemanTalk({ role: "system", body: "Run finished", metadata: {
        kind: "run_result", run_id: run.id, status: "completed", project_id: projects[1].id, business_system_id: system.id,
      } });
      expect(result.message.metadata).not.toHaveProperty("project_name");
      const get = (path: string) => app.fetch(new Request("http://remote.example" + path, {
        headers: { authorization: "Bearer reader", accept: "text/event-stream" }, signal: AbortSignal.timeout(8000),
      }));
      const expected = [
        { role: "operator", metadata: { project_name: "Billing", business_system_name: "Production line", unit_name: "Operator for Billing" } },
        { role: "system", metadata: { project_name: "Billing", business_system_name: "Production line", kind: "run_result" } },
      ];
      const sources = (talk: TalkMessage[]) => talk.filter(item => item.role === "operator" || item.role === "system")
        .sort((a,b) => a.role.localeCompare(b.role));
      const bootstrap = await get("/api/web/bootstrap");
      expect(bootstrap.status).toBe(200);
      expect(sources((await bootstrap.json()).talk)).toMatchObject(expected);
      const history = await get("/api/web/talk");
      expect(history.status).toBe(200);
      const historySources = sources(await history.json());
      expect(historySources).toMatchObject(expected);

      const stream = await get(`/api/${mode === "sync" ? "v1" : "async"}/events?cursor=${cursor}&event_type=talk.message.created`);
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader();
      try {
        const decoder = new TextDecoder();
        let received = "";
        const events: TalkMessage[] = [];
        while (events.length < expected.length) {
          const { done, value } = await reader.read();
          if (done) break;
          received += decoder.decode(value, { stream: true });
          for (let end = received.indexOf("\n\n"); end >= 0; end = received.indexOf("\n\n")) {
            const line = received.slice(0, end).split("\n").find(row => row.startsWith("data: "));
            received = received.slice(end + 2);
            if (line) events.push(JSON.parse(line.slice(6)));
          }
        }
        expect(events).toMatchObject(expected);
      } finally { await reader.cancel(); }

      const oldSource = historySources[0];
      const inboxId = String(oldSource.metadata.inbox_id);
      await store.claimForemanMessage(result.envelope.id);
      await store.completeForemanMessage(result.envelope.id);
      const makeOld = store.db.query("UPDATE business_talk_messages SET created_at=? WHERE id=?");
      await makeOld.run("2000-01-01T00:00:00.000Z", oldSource.id);
      await makeOld.run("2000-01-01T00:00:00.000Z", result.message.id);
      const outside = await store.enqueueForemanTalk({ role: "user", body: "Private Shipping source", metadata: {
        project_id: projects[0].id, business_system_id: system.id,
      } });
      await makeOld.run("2000-01-01T00:00:00.000Z", outside.message.id);
      const recentRows = Array.from({ length: 80 }, (_, index) => [
        "recent-chat-" + index, "user", "Recent discussion " + index,
        JSON.stringify({ business_system_id: system.id, project_id: projects[1].id }), "2020-01-01T00:00:00.000Z",
      ]);
      await store.db.query(`INSERT INTO business_talk_messages(id,role,body,metadata,created_at)
        VALUES ${recentRows.map(() => "(?,?,?,?,?)").join(",")}`).run(...recentRows.flat());

      const historyWithQueue = await (await get("/api/web/talk?limit=1")).json() as TalkMessage[];
      expect(historyWithQueue.map(({ id }) => id)).toContain(oldSource.id);
      expect(historyWithQueue.map(({ id }) => id)).not.toContain(result.message.id);
      expect(historyWithQueue.map(({ id }) => id)).not.toContain(outside.message.id);
      const bootstrapWithQueue = await (await get("/api/web/bootstrap")).json() as {
        foremanTurns: Array<{ id: string; status: string }>;
      };
      expect(bootstrapWithQueue.foremanTurns.find(({ id }) => id === inboxId)).toMatchObject({ status: "queued" });
      expect(bootstrapWithQueue.foremanTurns.some(({ id }) => id === outside.envelope.id)).toBe(false);

      const claimsCursor = await store.latestEventSequence();
      expect(await store.claimForemanMessage(outside.envelope.id, "private-claim")).toBeDefined();
      expect(await store.claimForemanMessage(inboxId, "fixture-claim")).toBeDefined();
      if (async) {
        const claimedEvents = await get(`/api/async/events?cursor=${claimsCursor}&event_type=foreman.message.claimed&project_id=${projects[1].id}`);
        const claims = claimedEvents.body!.getReader();
        try {
          let contents = "";
          const decoder = new TextDecoder();
          while (!contents.includes("data: ")) {
            const { done, value } = await claims.read();
            if (done) break;
            contents += decoder.decode(value, { stream: true });
          }
          expect(contents).toContain(inboxId);
          expect(contents).not.toContain(outside.envelope.id);
        } finally { await claims.cancel(); }
      }
      const historyWithRunning: TalkMessage[] = await (await get("/api/web/talk?limit=1")).json();
      expect(historyWithRunning.map(({ id }) => id)).toContain(oldSource.id);
      expect(historyWithRunning.map(({ id }) => id)).not.toContain(result.message.id);
      expect(historyWithRunning.map(({ id }) => id)).not.toContain(outside.message.id);
      const bootstrapWithRunning = await (await get("/api/web/bootstrap")).json() as {
        talk: TalkMessage[]; foremanTurns: Array<{ id: string; messageId: string; status: string }>;
      };
      expect(bootstrapWithRunning.talk.filter(message => message.id === oldSource.id)).toHaveLength(1);
      expect(bootstrapWithRunning.talk.some(({ id }) => id === outside.message.id)).toBe(false);
      expect(bootstrapWithRunning.foremanTurns.find(({ id }) => id === inboxId)).toMatchObject({ status: "claimed" });
      expect(bootstrapWithRunning.foremanTurns.some(({ id }) => id === outside.envelope.id)).toBe(false);

      if (sync) {
        sync.store.finishForemanTurn(inboxId, { claimToken: "fixture-claim", businessStatus: "applied",
          reply: { body: "Reply to the old signal", metadata: {} } });
      } else await (await async!.store).replyForemanMessage(inboxId, "Reply to the old signal");

      const window: TalkMessage[] = await (await get("/api/web/talk")).json();
      expect(window.some(message => message.id === oldSource.id)).toBe(false);
      expect(window.some(message => message.body === "Reply to the old signal")).toBe(true);
      const restored = await (await get("/api/web/bootstrap")).json() as {
        talk: TalkMessage[]; foremanTurns: Array<{ id: string; messageId: string; status: string }>;
      };
      expect(restored.talk.filter(message => message.id === oldSource.id)).toEqual([
        { ...oldSource, createdAt: "2000-01-01T00:00:00.000Z" },
      ]);
      expect(restored.talk.some(message => message.id === result.message.id)).toBe(false);
      expect(restored.foremanTurns.find(turn => turn.id === inboxId))
        .toMatchObject({ messageId: oldSource.id, status: "done", businessStatus: "applied", cancellable: false });
    } finally {
      await app.shutdown();
      if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

}

test("sync projects only safe fault codes belonging to the originating Operator attempt", () => checkFaultProjection("sync"));
test("async projects only safe fault codes belonging to the originating Operator attempt", () => checkFaultProjection("async"));

async function checkFaultProjection(mode: "sync" | "async") {
    const root = mkdtempSync(join(tmpdir(), "mao-talk-fault-code-"));
    const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
    const async = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = sync ?? async!;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Fault fixture" });
      await store.createBusinessUnit({ id: "fixture-operator", name: "Fixture", businessSystemId: system.id,
        kind: "operator", status: "ready", metadata: {} });
      const run = sync ? sync.store.createBusinessRun(system.id, "test")!
        : await (await async!.store).createBusinessRun({ businessSystemId: system.id, dispatch: false });
      const [original] = await store.listUnitRuns(run.id);
      if (sync) sync.store.completeUnitRun(original.id, "failed", [], "SESSION_TIMEOUT");
      else await (await async!.store).completeUnitRun(original.id, "failed", [], "SESSION_TIMEOUT");
      const [signal] = await store.listOperatorSignals(system.id);
      expect(signal?.id).toBeDefined();
      const read = async () => {
        const response = await app.fetch(new Request("http://localhost/api/web/talk"));
        expect(response.status).toBe(200);
        return (await response.json() as TalkMessage[]).find(({ metadata }) => metadata.signal_id === signal.id)?.metadata;
      };
      expect(await read()).toMatchObject({ fault_attempt: 1, fault_code: "SESSION_TIMEOUT",
        fault_recovery: { phase: "processing" }, unit_name: "Fixture" });
      const page = { items: [{ id: run.id, status: "failed" }] };
      const dashboard = async () => (await app.fetch(new Request("http://localhost/api/web/bootstrap"))).json();
      expect(await dashboard()).toMatchObject({ dashboard: { exceptions: 0 }, operator_signals: [{ id: signal.id, internal: true }] });
      const listed = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/runs?limit=8"));
      expect((await listed.json()).items[0]).toMatchObject({ status: "failed", recovery: { phase: "processing" } });
      const linked = async () => {
        const response = await app.fetch(new Request("http://localhost/api/v1/runs/" + run.id));
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await linked()).toMatchObject({ status: "failed", recovery: { phase: "processing" } });
      expect((await runRecoveryWindow(store.db, page)).get(run.id)).toEqual({ phase: "processing" });
      expect((await runRecoveryWindow(store.db, page, ["other-project"])).size).toBe(0);
      await store.db.query(`UPDATE foreman_outbox SET status='done',business_status='verification_pending'
        WHERE id=(SELECT foreman_inbox_id FROM operator_foreman_signals WHERE id=?)`).run(signal.id);
      expect((await runRecoveryWindow(store.db, page)).get(run.id)).toEqual({ phase: "unresolved" });
      expect(await read()).toMatchObject({ fault_recovery: { phase: "unresolved" } });
      const unresolved = await dashboard();
      expect(unresolved.dashboard.exceptions).toBe(1);
      expect(unresolved.operator_signals.find((item: { id: string }) => item.id === signal.id)?.internal).toBeUndefined();
      expect(await linked()).toMatchObject({ status: "failed", recovery: { phase: "unresolved" } });
      const running = { items: [{ id: run.id, status: "running" }] };
      const setWait = async (inboxId: string, cancelledAt?: string) => {
        const value = JSON.stringify({ externalWait: { inboxId, cancelledAt } });
        await store.db.query("UPDATE action_requests SET payload=? WHERE source='operator_signal' AND source_id=?").run(value, signal.id);
      };
      const faultInbox = String((await read())?.fault_inbox_id);
      await setWait(faultInbox);
      expect(await read()).toMatchObject({ fault_recovery: { phase: "waiting" } });
      expect((await runRecoveryWindow(store.db, running)).size).toBe(0);
      await store.db.query("UPDATE unit_runs SET status='waiting_resources' WHERE id=?").run(original.id);
      expect((await runRecoveryWindow(store.db, running)).get(run.id)).toEqual({ phase: "waiting" });
      const cancelledAt = new Date().toISOString();
      await setWait("previous-inbox", cancelledAt);
      expect((await runRecoveryWindow(store.db, running)).get(run.id)).toEqual({ phase: "unresolved" });
      await setWait(faultInbox, cancelledAt);
      const cancelled = { phase: "unresolved", recheckCancelled: true };
      expect((await runRecoveryWindow(store.db, running)).get(run.id)).toEqual(cancelled);
      expect((await read())?.fault_recovery).toEqual(cancelled);
      await store.db.query("UPDATE operator_faults SET status='resolved' WHERE signal_id=?").run(signal.id);
      expect((await runRecoveryWindow(store.db, running)).size).toBe(0);
      expect((await read())?.fault_recovery).toEqual({ phase: "verified" });
      await store.db.query("UPDATE unit_runs SET status='failed' WHERE id=?").run(original.id);
      expect(await linked()).toMatchObject({ status: "failed", recovery: { phase: "verified" } });
      const updateUnit = store.db.query("UPDATE unit_runs SET attempt=?,error=? WHERE id=?");
      await updateUnit.run(1, "FIXTURE_PRIVATE_ERROR", original.id);
      expect(await read()).toMatchObject({ fault_attempt: 1, fault_code: "operator-execution-failed" });
      await updateUnit.run(2, "CONTROL_PLANE_RESTART", original.id);
      expect(await linked()).not.toHaveProperty("recovery");
      expect(await read()).toMatchObject({ fault_attempt: 1, fault_code: "operator-execution-failed" });
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
}
