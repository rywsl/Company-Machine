import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { configurationFaultTargets, openForemanMailbox } from "../src/foreman-mailbox";
import { foremanOperatorInstructions } from "../src/foreman-operator-instructions";
import { redactForemanText } from "../src/foreman-credentials";
import { request } from "../src/legacy/factoryctl";

test("Foreman reads current instructions only for a scoped production Operator with a live claim", { timeout: 20_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-instructions-"));
    const app = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
    try {
      const store = await app.store;
      const { id: systemId } = await store.createBusinessSystem({ name: "Instructions" });
      const intake = { name: "One", requirements: "Initial instructions", businessSystemId: systemId, business_system_id: systemId, skip_default_units: true };
      const { id: projectId } = await store.createIntake(intake);
      const other = await store.createIntake({ ...intake, name: "Two", requirements: "Other instructions" });
      const target = { systemId, unitId: "production" };
      for (const id of ["production", "other", "developer", "machine", "unbound"]) {
        await store.createBusinessUnit({ id, name: id, businessSystemId: systemId, kind: id === "machine" ? "machine" : "operator",
          projectId: id === "other" ? other.id : id === "unbound" ? undefined : projectId, status: "ready",
          metadata: id === "developer" ? { operator_role: "developer" } : {} });
      }
      const read = foremanOperatorInstructions(store, {})!;
      expect(foremanOperatorInstructions(store, { signal_kind: "operator_configuration_fault" })).toBeUndefined();
      expect(foremanOperatorInstructions(store, { signal_kind: "permission_request" })).toBeUndefined();
      const traces: unknown[] = [];
      const scope = {
        inboxId: "instructions", systems: new Set([systemId]), projectId,
        projectSystem: (id: string) => [projectId, other.id].includes(id) ? systemId : undefined,
        operatorInstructions: read, ownsClaim: () => true, canWrite: () => false,
        redactText: (text: string) => redactForemanText(text, "test-value"),
        onOperation: (trace: unknown) => { traces.push(trace); },
      };
      type Scope = Parameters<typeof openForemanMailbox>[0];
      const invoke = async (args: Record<string, unknown>, override: Partial<Scope> = {}) => {
        const mailbox = openForemanMailbox({ ...scope, ...override }, async (request) => app.fetch(request));
        try { return await request("business.units", args, { ctl: mailbox.root, timeoutMs: 4_000, pollIntervalMs: 5 }); }
        finally { await mailbox.stop(); mailbox.remove(); }
      };
      const revision = (id: string, kind: string, status: string, requirements: string, activated: string) =>
        store.db.query(`INSERT INTO runtime_revisions
          (id,business_system_id,target_kind,target_id,configuration,patch_summary,created_by,status,created_at,activated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, systemId, kind, target.unitId, JSON.stringify({ requirements, token: "private-config" }),
          "not instructions", "fixture", status, activated, activated);
      await revision("future", "operator", "draft", "Future", "2026-05-01");
      await revision("ignored", "machine", "active", "Machine", "2026-04-01");
      await revision("empty", "operator", "active", "   ", "2026-01-01");
      const initial = await invoke(target);
      expect(initial.ok).toBe(true);
      expect((initial.result as Array<{ operatorInstructions: unknown }>)[0].operatorInstructions).toEqual({
        source: "project", requirements: "Initial instructions",
      });
      await revision("a", "operator", "active", "Earlier", "2026-02-01");
      await revision("b", "operator", "active", "  Current instructions test-value Authorization: Bearer fixture  ", "2026-02-01");
      const current = await invoke(target);
      expect((current.result as Array<{ operatorInstructions: unknown }>)[0].operatorInstructions).toEqual({
        source: "revision", revisionId: "b", requirements: "Current instructions [REDACTED] Authorization=[REDACTED]",
      });
      expect(JSON.stringify(current)).not.toContain("private-config");
      const http = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${systemId}/units?unit_id=production`));
      expect(http.status).toBe(200);
      expect(await http.text()).not.toMatch(/operatorInstructions|Current instructions|Initial instructions/);
      const list = await invoke({ systemId });
      expect(list.ok).toBe(true);
      expect(JSON.stringify(list)).not.toContain("operatorInstructions");
      expect((await invoke({ systemId, unitId: "other" })).result).toEqual([]);
      for (const unitId of ["developer", "machine", "unbound"]) {
        expect(JSON.stringify(await invoke({ systemId, unitId }, { projectId: undefined }))).not.toContain("operatorInstructions");
      }
      for (const override of [{ ownsClaim: undefined }, { permissionSignal: null }, { configurationTargetIds: new Set([target.unitId]) },
        { projectSystem: () => "wrong" }, { systems: new Set<string>() }]) {
        expect(JSON.stringify(await invoke(target, override))).not.toContain("operatorInstructions");
      }
      let owned = true;
      expect(await invoke(target, { ownsClaim: () => owned, operatorInstructions: async (...args) => {
        const result = await read(...args);
        owned = false;
        return result;
      } })).toMatchObject({ ok: false, error: { code: "FOREMAN_CLAIM_LOST" } });
      expect(JSON.stringify(traces)).not.toMatch(/operatorInstructions|Current instructions|Initial instructions|Other instructions/);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} previews an incompatible profile and repairs every affected unit from a grouped configuration task without a run`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-configuration-fault-"));
    const app = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
    let mailbox: ReturnType<typeof openForemanMailbox> | undefined;
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Configurable Operators" });
      for (const id of ["operator-a", "operator-b", "unaffected-script"]) {
        await store.createBusinessUnit({ id, name: id, businessSystemId: system.id, kind: "operator", harnessRuntime: "codex", status: "ready",
          metadata: id === "unaffected-script" ? { operator_mode: "script" } : {} });
      }
      const call = async (path: string, method: string, payload: unknown) => app.fetch(new Request(`http://localhost${path}`, {
        method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      }));
      const configure = (model: string, preview = false) => call("/api/web/harnesses/configure" + (preview ? "?preview=1" : ""), "POST",
        { model, role: "operator", runtime: "codex", base_url: "https://fixture.example/v1", execution_mode: "native_host" });
      expect((await configure("healthy-model")).status).toBe(200);
      const preview = await configure("-invalid-model", true);
      expect(preview.status).toBe(200);
      const proposal = await preview.json() as { preview: boolean; compatibilityChanges: Array<{ unitId: string; current: { reason: string } }> };
      expect(proposal.preview).toBe(true);
      expect(proposal.compatibilityChanges.map(({ unitId, current }) => [unitId, current.reason]).sort()).toEqual([
        ["operator-a", "operator-model-invalid"], ["operator-b", "operator-model-invalid"],
      ]);
      expect((await store.listHarnessProfiles()).find(({ id }) => id === "operator:codex")?.model).toBe("healthy-model");
      expect(await store.listForemanInbox()).toHaveLength(0);
      const saved = await configure("-invalid-model");
      expect(saved.status).toBe(200);
      const { faultInboxIds } = await saved.json() as { faultInboxIds: string[] };
      expect(faultInboxIds).toHaveLength(1);
      expect(await store.listForemanInbox()).toHaveLength(1);
      expect((await (await configure("-invalid-model")).json() as { faultInboxIds: string[] }).faultInboxIds).toEqual([]);
      const message = (await store.listTalkMessages()).find(({ metadata }) => metadata.inbox_id === faultInboxIds[0]);
      expect(message?.role).toBe("system");
      expect(message?.metadata.run_id).toBeUndefined();
      const targets = configurationFaultTargets(message!.metadata);
      expect([...targets!].sort()).toEqual(["operator-a", "operator-b"]);
      const receipts = new Map<string, Record<string, unknown>>();
      mailbox = openForemanMailbox({ inboxId: faultInboxIds[0], systems: new Set([system.id]), projectSystem: () => undefined,
        configurationTargetIds: targets, canWrite: () => true,
        onConfigurationChecked: (unitId, readiness) => { receipts.set(unitId, readiness); } }, async (request) => app.fetch(request));
      const invoke = (op: string, args: Record<string, unknown>) => request(op, args, { ctl: mailbox!.root, timeoutMs: 4_000 });
      expect(await invoke("business.run", { systemId: system.id })).toMatchObject({ ok: false, error: { code: "FOREMAN_CONFIGURATION_TASK_SCOPE" } });
      expect(await invoke("business.bind", { systemId: system.id, unitId: "unaffected-script", harness: "codex" }))
        .toMatchObject({ ok: false, error: { code: "FOREMAN_CONFIGURATION_TASK_SCOPE" } });
      expect((await invoke("platform.harness.configure", { role: "operator", runtime: "codex", model: "healthy-model" })).ok).toBe(false);
      const profileId = "operator:codex:repair-fixture";
      expect((await invoke("platform.harness.configure", { role: "operator", runtime: "codex", model: "healthy-model", profileId, executionMode: "native_host" })).ok).toBe(true);
      for (const unitId of targets!) {
        expect((await invoke("business.bind", { systemId: system.id, unitId, harness: "codex", profileId })).ok).toBe(true);
        const read = await invoke("business.units", { systemId: system.id, unitId });
        expect(read.ok).toBe(true);
        expect(read.result).toHaveLength(1);
        const [unit] = read.result as Array<{ id: string; operatorReadiness: Record<string, unknown> }>;
        expect(unit.id).toBe(unitId);
        expect(unit.operatorReadiness).toMatchObject({ runtime: "codex", profileId, effectiveModel: "healthy-model" });
        expect(unit.operatorReadiness.reason).toBeUndefined();
      }
      expect([...receipts.keys()].sort()).toEqual(["operator-a", "operator-b"]);
      expect([...receipts.values()].every(({ reason }) => reason === undefined)).toBe(true);
      expect(await store.listBusinessRuns(system.id)).toHaveLength(0);

      const disable = { acp: { enabled: { codex: false } } };
      const policyPreview = await call("/api/v1/platform/settings?preview=1", "PATCH", disable);
      expect(policyPreview.status).toBe(200);
      const affected = await policyPreview.json() as { affectedUnits: Array<{ unitId: string; current: { reason: string } }> };
      expect(affected.affectedUnits.map(({ unitId, current }) => [unitId, current.reason]).sort()).toEqual([
        ["operator-a", "operator-adapter-disabled"], ["operator-b", "operator-adapter-disabled"],
      ]);
      expect(await store.listForemanInbox()).toHaveLength(1);
      const disabled = await call("/api/v1/platform/settings", "PATCH", disable);
      expect((await disabled.json() as { faultInboxIds: string[] }).faultInboxIds).toHaveLength(1);
      const duplicate = await call("/api/v1/platform/settings", "PATCH", disable);
      expect((await duplicate.json() as { faultInboxIds: string[] }).faultInboxIds).toEqual([]);
      expect(await store.listForemanInbox()).toHaveLength(2);
      expect(await store.listBusinessRuns(system.id)).toHaveLength(0);
    } finally {
      await mailbox?.stop();
      mailbox?.remove();
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
