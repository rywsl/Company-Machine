import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { publicFaultExternalWait } from "../src/operator-faults";
import { createApp } from "../src/server";

for (const mode of ["sync", "async"] as const) {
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
      const wait = await register(120_000);
      expect(previousWait.waitId).not.toBe(wait.waitId);
      const path = `/api/v1/business-systems/${system.id}/runs/${run.id}`;
      const target = { unitRunId: unit.id, attempt: unit.attempt, waitId: wait.waitId };
      const cancel = (host: string, headers: HeadersInit = {}, body: object = target) => app.fetch(new Request(`http://${host}${path}/fault-wait/cancel`, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
      }));
      expect((await cancel("localhost", { origin: "https://unrelated.invalid" })).status).toBe(401);
      expect((await cancel("external.invalid")).status).toBe(401);

      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        project: { role: "foreman", projects: [own.id] },
        sibling: { role: "foreman", projects: [other.id] },
        viewer: { role: "viewer", projects: [own.id] },
        operator: { role: "operator", projects: [own.id] },
        system: { role: "foreman", business_systems: [system.id] },
      });
      process.env.MAO_CSRF_TOKEN = "fault-wait-csrf";
      const headers = (token: string) => ({ authorization: `Bearer ${token}`, "x-mao-csrf": "fault-wait-csrf" });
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
