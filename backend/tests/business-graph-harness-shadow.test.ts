import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBusinessGraphHarnessShadow, type ShadowOperatorBinding, type ShadowOperatorCase } from "../src/business-graph-harness-shadow";
import { OfficialCliTransport, type OfficialSpawn } from "../src/harness";
import { canonicalBytes, digestBytes } from "../src/legacy/foundation";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";

const binding = {
  unitId: "operator-test", profileId: "operator:claude-code", runtime: "claude-code", model: "fixture-model",
  image: "local/shadow-fixture@sha256:" + "a".repeat(64), network: "none",
} satisfies ShadowOperatorBinding;
const digest = digestBytes(canonicalBytes({ kind: "fixture.report", recordType: "artifact", summary: "accepted" }));
const sample = { ...binding, task: "Report the expected result for the synthetic case.", outputDigests: [digest] } satisfies ShadowOperatorCase;
const record = { type: "mao.record", kind: "fixture.report", record_type: "artifact", ref: "artifact://fixture", summary: "accepted" };
const success = { type: "result", result: "done" };

function fakeCli(events: object[]) {
  const bytes = new TextEncoder().encode(events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  return {
    stdout: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
    exited: Promise.resolve(0),
    kill() {},
  };
}

test("offline Harness shadow uses the declared production binding and compares actual records", async () => {
  let started = 0;
  const result = await runBusinessGraphHarnessShadow(binding, sample, {
    cwd: import.meta.dir,
    openTransport: (definition, turn) => new OfficialCliTransport(definition, turn.ownCliProcess((argv, options) => {
      started++;
      expect(argv[0]).toBe("claude");
      expect(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2)).toEqual(["--model", binding.model]);
      expect(options.containerImage).toBe(binding.image);
      expect(options.network).toBe("none");
      expect(options.pullPolicy).toBe("never");
      expect(options.env).toEqual({});
      expect(options.projectSources).toBeUndefined();
      expect(options.foremanMailbox).toBeUndefined();
      expect(options.operatorMailbox).toBeUndefined();
      expect(options.materialFiles).toBeUndefined();
      return fakeCli([record, success]);
    })),
  });
  expect(started).toBe(1);
  expect(result).toMatchObject({ state: "passed", unitId: binding.unitId, outputDigests: [digest] });
});

for (const mode of ["local", "async"] as const) {
  test(`${mode} release gates declared samples, stores evidence and invalidates it on rebinding`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-offline-release-"));
    let accepted = false;
    let spawned = 0;
    let beforeOutput: (() => Promise<void>) | undefined;
    const spawn: OfficialSpawn = async (_argv, options) => {
      expect(options.pullPolicy).toBe("never");
      expect(options.network).toBe("none");
      spawned++;
      await beforeOutput?.();
      return fakeCli([{ ...record, summary: accepted ? "accepted" : "wrong" }, success]);
    };
    const ordinary = mode === "local" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, operator: { spawn } }) : undefined;
    const production = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, spawn }) : undefined;
    const platform = ordinary ?? production!;
    const state = await platform.store;
    try {
      const system = await state.createBusinessSystem({ name: "Offline fixture" });
      await state.createBusinessUnit({ id: binding.unitId, businessSystemId: system.id, kind: "operator", name: "Offline fixture",
        harnessRuntime: binding.runtime, model: binding.model, status: "ready", metadata: {} });
      if (ordinary) ordinary.store.saveHarnessProfile({ runtime: binding.runtime, role: "operator", baseUrl: "", model: binding.model, mode: "session", image: binding.image, network: "none" });
      if (production) await (await production.store).saveHarnessProfile({ runtime: binding.runtime, role: "operator", base_url: "", model: binding.model, mode: "session", image: binding.image, network: "none" });
      const graph = { nodes: [{ id: binding.unitId, type: "operator" }], edges: [] };
      const request = async (route: string, body?: unknown) => {
        const reply = await platform.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/graph" + route, body === undefined ? undefined : {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        }));
        return { status: reply.status, body: await reply.json() as Record<string, any> };
      };
      const draft = await request("/releases", { graph, offlineSamples: [sample] });
      expect(draft).toMatchObject({ status: 201, body: { offlineShadow: { state: "not_performed" } } });
      const path = "/releases/" + draft.body.id;
      expect(await request(path + "/publish", {})).toMatchObject({ status: 409, body: { code: "GRAPH_OFFLINE_SHADOW_REQUIRED" } });
      expect(await request("", { graph })).toMatchObject({ status: 409, body: { code: "GRAPH_OFFLINE_SHADOW_REQUIRED" } });
      const inherited = await request("/releases", { graph });
      expect(inherited.body.offlineShadow).toMatchObject({ state: "not_performed", cases: [{ unitId: binding.unitId }] });
      expect(await request(path + "/shadow", {})).toMatchObject({ status: 200, body: { state: "failed" } });
      expect(await request(path + "/publish", {})).toMatchObject({ status: 409, body: { code: "GRAPH_OFFLINE_SHADOW_REQUIRED" } });
      accepted = true;
      beforeOutput = async () => {
        expect(await request(path + "/shadow", {})).toMatchObject({ status: 409, body: { code: "GRAPH_OFFLINE_SHADOW_RUNNING" } });
        await state.updateOperatorBinding(system.id, binding.unitId, { harnessRuntime: binding.runtime as "claude-code", model: "changed-model" });
      };
      const changed = await request(path + "/shadow", {});
      expect(changed).toMatchObject({ status: 409, body: { code: "GRAPH_OFFLINE_SHADOW_STALE" } });
      expect(await request(path + "/publish", {})).toMatchObject({ status: 409, body: { code: "GRAPH_OFFLINE_SHADOW_REQUIRED" } });
      beforeOutput = undefined;
      await state.updateOperatorBinding(system.id, binding.unitId, { harnessRuntime: binding.runtime as "claude-code", model: binding.model });
      expect(await request(path + "/shadow", {})).toMatchObject({ status: 200, body: { state: "passed" } });
      expect(await request(path + "/publish", {})).toMatchObject({ status: 200, body: { offlineShadow: { state: "passed" } } });
      expect(spawned).toBe(3);
      expect(await state.listBusinessSystemArtifacts(system.id)).toHaveLength(0);
    } finally {
      ordinary?.stop();
      await production?.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
}

test("offline Harness shadow does not start an unbound or external provider", async () => {
  const openTransport = () => { throw new Error("fixture must be rejected before startup"); };
  for (const network of ["bridge", "egress"]) {
    expect(await runBusinessGraphHarnessShadow({ ...binding, network }, sample, { cwd: import.meta.dir, openTransport }))
      .toMatchObject({ state: "not_performed", reason: "offline_binding_unavailable" });
  }
  const baseUrl = "https://provider.example/api";
  expect(await runBusinessGraphHarnessShadow({ ...binding, baseUrl }, { ...sample, baseUrl }, { cwd: import.meta.dir, openTransport }))
    .toMatchObject({ state: "not_performed", reason: "offline_provider_unavailable" });
  expect(await runBusinessGraphHarnessShadow(binding, { ...sample, model: "another-model" }, { cwd: import.meta.dir, openTransport }))
    .toMatchObject({ state: "not_performed", reason: "offline_binding_unavailable" });
  expect(await runBusinessGraphHarnessShadow(binding, { ...sample, outputDigests: [] }, { cwd: import.meta.dir, openTransport }))
    .toMatchObject({ state: "not_performed", reason: "invalid_shadow_fixture" });
});

test("offline Harness shadow rejects missing, changed, and side-effectful records", async () => {
  for (const [events, reason] of [
    [[success], "shadow_output_mismatch"],
    [[{ ...record, summary: "changed" }, success], "shadow_output_mismatch"],
    [[{ ...record, files: [{ staged: "production.txt" }] }, success], "shadow_record_invalid"],
    [[{ type: "mao.secret_request", name: "PRODUCTION_KEY" }, record, success], "shadow_resource_requested"],
  ] as const) {
    const result = await runBusinessGraphHarnessShadow(binding, sample, {
      cwd: import.meta.dir,
      openTransport: (definition, turn) => new OfficialCliTransport(definition, turn.ownCliProcess(() => fakeCli([...events]))),
    });
    expect(result).toMatchObject({ state: "failed", reason });
  }
});
