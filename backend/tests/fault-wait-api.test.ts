import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { publicFaultExternalWait } from "../src/operator-faults";
import { foremanPatrolCancelledEvent } from "../src/operator-experience-review";
import { createApp } from "../src/server";

for (const mode of ["sync", "async"] as const) {
  test(`${mode} scopes and pages follow-up logs, including historical events`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-fault-review-log-"));
    const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false }) : undefined;
    const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} }) : undefined;
    const app = (sync ?? asyncApp)!;
    try {
      const asyncStore = await asyncApp?.store;
      const store = (sync?.store ?? asyncStore)!;
      const system = await store.createBusinessSystem({ name: "Follow-up log factory" });
      const project = (name: string) => sync ? sync.store.createIntake({ name, business_system_id: system.id, skip_default_units: true })
        : asyncStore!.createProject({ name, businessSystemId: system.id });
      const own = await project("Own");
      const sibling = await project("Sibling");
      await store.createBusinessUnit({ id: "own", kind: "operator", businessSystemId: system.id, projectId: own.id, name: "Own", status: "ready", metadata: {} });
      await store.createBusinessUnit({ id: "sibling", kind: "operator", businessSystemId: system.id, projectId: sibling.id, name: "Sibling", status: "ready", metadata: {} });
      const run = sync ? sync.store.createBusinessRun(system.id)! : await asyncStore!.createBusinessRun({ businessSystemId: system.id });
      const units = await store.listUnitRuns(run.id);
      const location = (unitId: string) => ({ runId: run.id, unitRunId: units.find(unit => unit.unitId === unitId)!.id });
      const scheduled = await store.appendEvent("operator.fault.external_wait", { ...location("own"), responsible: "legacy owner" });
      const deadline = await store.appendEvent("operator.fault.external_woke", { ...location("own"), wakeReason: "deadline" });
      const evidence = await store.appendEvent("operator.fault.external_woke", { ...location("own"), wakeReason: "evidence_changed" });
      await store.appendEvent("operator.fault.external_wait", { ...location("sibling"), projectId: own.id });
      for (let index = 0; index < 101; index++) await store.appendEvent("operator.run.trace", { ...location("own"), businessSystemId: system.id, projectId: own.id });
      const requeued = await store.appendEvent("operator.signal.recovered", { ...location("own"), source: "operator-binding-fault", severity: "blocking" });
      await store.appendEvent("operator.signal.recovered", { ...location("own"), source: "harness" });
      const cancelled = await store.appendEvent("operator.fault.external_wait_cancelled", { ...location("own"), systemId: system.id });
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ admin: { role: "admin" }, viewer: { role: "viewer", projects: [own.id] } });

      type LogPage = { items: { id: string; kind: string; review?: { title: string } }[]; olderCursor: string | null };
      const logPage = async (query: string, token = "viewer"): Promise<LogPage> => {
        const reply = await app.fetch(new Request(`http://localhost/api/web/logs/page?${query}`, { headers: { authorization: `Bearer ${token}` } }));
        expect(reply.status).toBe(200);
        return reply.json() as Promise<LogPage>;
      };
      const category = `category=review&limit=2&business_system_id=${system.id}&project_id=${own.id}`;
      const first = await logPage(category);
      expect(first.items.map(({ id, review }) => [id, review?.title])).toEqual([[requeued.id, "重新派发故障信号"], [cancelled.id, "取消定时复查"]]);
      expect(first.olderCursor).toBe(String(requeued.seq));
      const second = await logPage(`${category}&cursor=${first.olderCursor}`);
      expect(second.items.map(({ id, review }) => [id, review?.title])).toEqual([[deadline.id, "到期唤醒复查"], [evidence.id, "证据变化唤醒复查"]]);
      const third = await logPage(`${category}&cursor=${second.olderCursor}`);
      expect(third.items.map(({ id, review }) => [id, review?.title])).toEqual([[scheduled.id, "登记定时复查"]]);
      expect(third.olderCursor).toBeNull();
      for (const otherCategory of ["run", "foreman", "security", "exception"]) {
        expect((await logPage(`category=${otherCategory}`, "admin")).items.every(item => !item.review)).toBe(true);
      }
      expect((await logPage("category=all", "admin")).items.some(item => item.id === cancelled.id)).toBe(true);

      const stream = await app.fetch(new Request(`http://localhost/api/v1/events?category=review&project_id=${own.id}`, {
        headers: { accept: "text/event-stream", authorization: "Bearer viewer", "last-event-id": String(evidence.seq) },
        signal: AbortSignal.timeout(3000),
      }));
      expect(stream.status).toBe(200);
      const reader = stream.body!.getReader();
      try {
        const decoder = new TextDecoder();
        expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
        expect(decoder.decode((await reader.read()).value)).toStartWith(`id: ${requeued.seq}\n`);
        expect(decoder.decode((await reader.read()).value)).toStartWith(`id: ${cancelled.seq}\n`);
      } finally {
        await reader.cancel();
      }
    } finally {
      await app.shutdown();
      if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`${mode} cancels the exact scheduled review through an authorized HTTP request`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-fault-wait-api-"));
    const authKeys = ["MAO_AUTH_TOKEN", "MAO_AUTH_SCOPES_JSON", "MAO_CSRF_TOKEN", "MAO_CORS_ORIGIN", "MAO_MACHINE_MANAGEMENT_ORIGIN"] as const;
    const previous = authKeys.map(key => process.env[key]);
    for (const key of authKeys) delete process.env[key];
    const sync = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false }) : undefined;
    const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      dispatchers: {} }) : undefined;
    const app = (sync ?? asyncApp)!;
    try {
      const asyncStore = await asyncApp?.store;
      const store = (sync?.store ?? asyncStore)!;
      const system = await store.createBusinessSystem({ name: "Fault review factory" });
      const own = sync ? sync.store.createIntake({ name: "Own", business_system_id: system.id, skip_default_units: true })
        : await asyncStore!.createProject({ name: "Own", businessSystemId: system.id });
      const other = sync ? sync.store.createIntake({ name: "Other", business_system_id: system.id, skip_default_units: true })
        : await asyncStore!.createProject({ name: "Other", businessSystemId: system.id });
      const operator = await store.createBusinessUnit({ id: "fault-review-operator", kind: "operator", name: "Reporter", businessSystemId: system.id,
        projectId: own.id, status: "ready", metadata: {} });
      const run = sync ? sync.store.createBusinessRun(system.id)! : await asyncStore!.createBusinessRun({ businessSystemId: system.id });
      const [unit] = await store.listUnitRuns(run.id);
      const failure = "official-harness-produced-no-record";
      if (sync) sync.store.blockOperatorBinding(unit, operator, { reason: failure });
      else await asyncStore!.completeUnitRun(unit.id, "failed", [], failure, undefined, [], unit.attempt);
      const inboxId = (sync ? sync.store.pendingUnitFaultInbox(unit.id, unit.attempt) : await asyncStore!.operatorFaultInbox(unit.id, unit.attempt))!;
      expect(await store.claimForemanMessage(inboxId, "test-owner")).toBeDefined();
      const source = { runId: run.id, unitRunId: unit.id, attempt: unit.attempt, inboxId };
      const register = async (delay: number) => {
        const input = { dependency: "Supplier restores service", wakeAt: new Date(Date.now() + delay).toISOString(), wakeOnEvidenceChange: true };
        const wait = sync ? sync.store.waitForExternalFault(system.id, source, input)?.wait : await asyncStore!.waitForExternalFault(system.id, source, input);
        return publicFaultExternalWait(wait)!;
      };
      const previousWait = await register(60_000);
      const savedWait = await register(120_000);
      const faultAction = (await store.db.query<{ id: string; payload: string }>(`
        SELECT action.id,action.payload FROM action_requests action
        JOIN operator_faults fault ON fault.signal_id=action.source_id
        WHERE fault.unit_run_id=? AND fault.attempt=?
      `).get(unit.id, unit.attempt))!;
      const legacyPayload = JSON.parse(faultAction.payload);
      delete legacyPayload.externalWait.waitId;
      await store.db.query("UPDATE action_requests SET payload=? WHERE id=?").run(JSON.stringify(legacyPayload), faultAction.id);
      const wait = publicFaultExternalWait(legacyPayload.externalWait)!;
      expect(previousWait.waitId).not.toBe(wait.waitId);
      expect(savedWait.waitId).not.toBe(wait.waitId);
      const path = `/api/v1/business-systems/${system.id}/runs/${run.id}`;
      const target = { unitRunId: unit.id, attempt: unit.attempt, waitId: wait.waitId };
      const cancel = (host: string, headers: HeadersInit = {}, body: object = target) => app.fetch(new Request(`http://${host}${path}/fault-wait/cancel`, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
      }));
      expect((await cancel("localhost", { origin: "https://unrelated.invalid" })).status).toBe(401);
      expect((await cancel("external.invalid")).status).toBe(401);

      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        admin: { role: "admin" },
        project: { role: "foreman", projects: [own.id] },
        sibling: { role: "foreman", projects: [other.id] },
        viewer: { role: "viewer", projects: [own.id] },
        operator: { role: "operator", projects: [own.id] },
        system: { role: "foreman", business_systems: [system.id] },
      });
      process.env.MAO_CSRF_TOKEN = "fault-wait-csrf";
      const headers = (token: string) => ({ authorization: `Bearer ${token}`, "x-mao-csrf": "fault-wait-csrf" });
      const tasksPath = "http://localhost/api/web/settings/scheduled-tasks";
      const scheduled = async (token: string, query = "") => {
        const reply = await app.fetch(new Request(`${tasksPath}${query}`, { headers: headers(token) }));
        expect(reply.status).toBe(200);
        return (await reply.json() as { items: { kind: string; id: string; scheduledAt: string; cancellable: boolean }[] }).items;
      };
      const cancelPatrol = (id: string, requestHeaders: HeadersInit, path = "foreman-patrol/cancel") => app.fetch(new Request(`${tasksPath}/${path}`, {
        method: "POST", headers: { "content-type": "application/json", ...requestHeaders }, body: JSON.stringify({ id }),
      }));
      const followup = { kind: "fault_followup", id: wait.waitId, scheduledAt: wait.wakeAt, systemId: system.id,
        systemName: system.name, unitRunId: unit.id, unitName: operator.name, runId: run.id, attempt: unit.attempt,
        dependency: wait.dependency, wakeOnEvidenceChange: true, cancellable: true };
      expect((await app.fetch(new Request("http://external.invalid/api/web/settings/scheduled-tasks"))).status).toBe(401);
      const initialTasks = await scheduled("admin");
      expect(initialTasks.filter(task => task.kind === "fault_followup")).toEqual([followup]);
      expect(initialTasks.filter(task => task.kind === "foreman_patrol")).toHaveLength(3);
      expect(await scheduled("project")).toEqual([followup]);
      expect(await scheduled("system")).toEqual([followup]);
      expect(await scheduled("viewer")).toEqual([{ ...followup, cancellable: false }]);
      expect(await scheduled("operator")).toEqual([{ ...followup, cancellable: false }]);
      expect(await scheduled("sibling")).toEqual([]);

      const platformUrl = "http://localhost/api/v1/platform/settings";
      const setPatrol = (enabled: boolean, token = "admin") => app.fetch(new Request(platformUrl, {
        method: "PATCH", headers: { ...headers(token), "content-type": "application/json" },
        body: JSON.stringify({ autonomy: { foremanPatrolEnabled: enabled } }),
      }));
      expect((await setPatrol(false, "viewer")).status).toBe(403);
      const interval = await app.fetch(new Request(platformUrl, {
        method: "PATCH", headers: { ...headers("admin"), "content-type": "application/json" },
        body: JSON.stringify({ autonomy: { experienceReviewIntervalHours: 7 } }),
      }));
      expect(interval.status).toBe(200);
      const firstPatrol = (await scheduled("admin")).find(task => task.kind === "foreman_patrol")!;
      const paused = await setPatrol(false);
      expect(paused.status).toBe(200);
      expect(await paused.json()).toMatchObject({ autonomy: { foremanPatrolEnabled: false, experienceReviewIntervalHours: 7 } });
      expect(await scheduled("admin", "?patrolLimit=10")).toEqual([followup]);
      expect((await cancelPatrol(firstPatrol.id, headers("admin"))).status).toBe(409);
      const saved = await app.fetch(new Request(platformUrl, { headers: headers("admin") }));
      expect(await saved.json()).toMatchObject({ autonomy: { foremanPatrolEnabled: false } });
      const resumed = await setPatrol(true);
      expect(resumed.status).toBe(200);
      expect(await resumed.json()).toMatchObject({ autonomy: { foremanPatrolEnabled: true, experienceReviewIntervalHours: 7 } });
      expect((await scheduled("admin")).filter(task => task.kind === "fault_followup")).toEqual([followup]);

      const patrols = (await scheduled("admin", "?patrolLimit=5")).filter(task => task.kind === "foreman_patrol");
      expect(patrols).toHaveLength(5);
      expect(patrols.every(patrol => patrol.cancellable)).toBe(true);
      expect(await scheduled("project", "?patrolLimit=5")).toEqual([followup]);
      const [first, second, third, fourth] = patrols;
      expect((await cancelPatrol(second.id, { authorization: "Bearer admin" })).status).toBe(401);
      expect((await cancelPatrol(second.id, headers("system"))).status).toBe(403);
      expect((await cancelPatrol(second.id, headers("viewer"))).status).toBe(403);
      expect((await cancelPatrol("", headers("admin"))).status).toBe(400);
      expect((await cancelPatrol("outdated", headers("admin"))).status).toBe(409);
      const cancelledPatrol = await cancelPatrol(second.id, headers("admin"));
      expect(cancelledPatrol.status).toBe(200);
      const patrolReceipt = await cancelledPatrol.json();
      expect(patrolReceipt).toMatchObject({ status: "cancelled", patrol: { id: second.id, scheduledAt: second.scheduledAt } });
      expect(await (await cancelPatrol(second.id, headers("admin"))).json()).toEqual(patrolReceipt);
      expect((await store.eventsAfter()).filter(event => event.type === foremanPatrolCancelledEvent)).toHaveLength(1);
      expect((await scheduled("admin")).filter(task => task.kind === "foreman_patrol")).toEqual([first, third, fourth]);
      const legacy = await cancelPatrol(second.id, headers("admin"), "experience-review/skip");
      expect(legacy.status).toBe(200);
      expect(await legacy.json()).toMatchObject({ status: "skipped", review: { id: second.id, scheduledAt: second.scheduledAt } });
      expect((await cancel("localhost", { authorization: "Bearer system" })).status).toBe(401);
      expect((await cancel("localhost", { ...headers("system"), origin: "https://unrelated.invalid" })).status).toBe(401);
      expect((await cancel("localhost", headers("viewer"))).status).toBe(403);
      expect((await cancel("localhost", headers("operator"))).status).toBe(403);
      expect((await cancel("localhost", headers("sibling"))).status).toBe(403);
      expect((await cancel("localhost", headers("project"), { ...target, projectId: other.id })).status).toBe(403);
      expect((await cancel("localhost", headers("project"), { ...target, attempt: 0 })).status).toBe(400);
      const stale = await cancel("localhost", headers("system"), { ...target, waitId: previousWait.waitId });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: "OPERATOR_FAULT_WAIT_NOT_CANCELLABLE" });

      const diagnosisWait = async (token: string) => {
        const reply = await app.fetch(new Request(`http://localhost${path}/diagnosis`, { headers: headers(token) }));
        expect(reply.status).toBe(200);
        const result = await reply.json() as { units: { attempt: number; wait: { actions: { externalWait: Record<string, unknown> }[] } }[] };
        expect(result.units[0].attempt).toBe(unit.attempt);
        return result.units[0].wait.actions[0].externalWait;
      };
      expect((await app.fetch(new Request(`http://localhost${path}/diagnosis`, { headers: headers("sibling") }))).status).toBe(403);
      expect(await diagnosisWait("viewer")).not.toHaveProperty("cancellable");
      expect(await diagnosisWait("project")).toMatchObject({ waitId: wait.waitId, status: "pending", cancellable: true });

      const response = await cancel("localhost", headers("project"));
      expect(response.status).toBe(200);
      const cancelled = await response.json();
      expect(cancelled).toMatchObject({ status: "cancelled", wait: { waitId: wait.waitId, status: "cancelled" } });
      expect(new Date(cancelled.wait.cancelledAt).toISOString()).toBe(cancelled.wait.cancelledAt);
      const replay = await cancel("localhost", headers("system"));
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(cancelled);
      const projected = await diagnosisWait("project");
      expect(projected).toMatchObject({ waitId: wait.waitId, status: "cancelled" });
      expect(projected).not.toHaveProperty("cancellable");
      expect(await scheduled("admin")).toEqual([first, third, fourth]);
      expect(await scheduled("project")).toEqual([]);
      expect(await store.getBusinessRun(run.id)).toMatchObject({ status: "failed" });
      expect(await store.getForemanMessage(inboxId)).toMatchObject({ status: "claimed" });

      delete process.env.MAO_AUTH_SCOPES_JSON;
      const localWait = await register(180_000);
      const localResponse = await cancel("localhost", { origin: "http://localhost" }, { ...target, waitId: localWait.waitId });
      expect(localResponse.status).toBe(200);
      expect(await localResponse.json()).toMatchObject({ wait: { waitId: localWait.waitId, status: "cancelled" } });
    } finally {
      await app.shutdown();
      for (const [index, key] of authKeys.entries()) {
        if (previous[index] === undefined) delete process.env[key];
        else process.env[key] = previous[index];
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
}
