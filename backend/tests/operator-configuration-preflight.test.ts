import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { configurationFaultTargets, openForemanMailbox } from "../src/foreman-mailbox";
import { request } from "../src/legacy/factoryctl";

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
