import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import type { BusinessUnit } from "../src/models";
import { resolveOperatorBinding } from "../src/operator-binding";
import { resolveOperatorCredentialGrant, startOperatorModelRelay } from "../src/operator-credential-delegation";

const unit: BusinessUnit = {
  id: "workstation", businessSystemId: "system", kind: "operator", name: "Operator", status: "ready",
  harnessRuntime: "codex", profileId: "operator:codex:workstation", metadata: {}, createdAt: "", updatedAt: "",
};

test("named Operator profiles require an exact role and runtime and never fill an implicit binding", () => {
  const named = { id: unit.profileId!, role: "operator", runtime: "codex", model: "delegated-model" };
  const standard = { id: "operator:codex", role: "operator", runtime: "codex", model: "shared-model" };
  expect(resolveOperatorBinding(unit, [named, standard])).toMatchObject({ model: "delegated-model", profile: named });
  expect(resolveOperatorBinding({ ...unit, profileId: undefined }, [named, standard])).toMatchObject({ model: "shared-model" });
  expect(resolveOperatorBinding({ ...unit, profileId: undefined }, [named])).toEqual({ reason: "operator-harness-not-configured" });
  expect(resolveOperatorBinding(unit, [{ ...named, role: "foreman" }])).toEqual({ reason: "operator-profile-role-mismatch" });
  expect(resolveOperatorBinding(unit, [{ ...named, runtime: "pi" }])).toEqual({ reason: "operator-profile-runtime-mismatch" });
});

test("delegation only accepts the exact selected model and provider endpoint", () => {
  const foreman = { id: "foreman:codex", role: "foreman", runtime: "codex", model: "m", baseUrl: "https://upstream.example/v1/" };
  const target = { id: unit.profileId!, role: "operator", runtime: "codex", model: "m", baseUrl: "https://upstream.example/v1" };
  expect(resolveOperatorCredentialGrant(unit, [foreman, target], foreman.id)).toMatchObject({
    unitId: unit.id, systemId: unit.businessSystemId, profileId: target.id, sourceProfileId: foreman.id,
    model: "m", endpoint: "https://upstream.example/v1", status: "active",
  });
  for (const baseUrl of ["https://upstream.example/v2", "https://another.example/v1"]) {
    expect(resolveOperatorCredentialGrant(unit, [foreman, { ...target, baseUrl }], foreman.id)).toBeUndefined();
  }
  expect(resolveOperatorCredentialGrant({ ...unit, model: "other" }, [foreman, target], foreman.id)).toBeUndefined();
});

test("provider calls use the private source credential and stop after revocation", async () => {
  const sourceKey = "fixture-foreman-provider-credential";
  let enabled = true;
  const calls: { path: string; key: string | null; body: unknown }[] = [];
  const provider = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    calls.push({ path: new URL(request.url).pathname, key: request.headers.get("authorization"), body: await request.json() });
    return Response.json({ text: sourceKey });
  } });
  const relay = await startOperatorModelRelay({ endpoint: `http://127.0.0.1:${provider.port}/v1`, protocol: "openai", model: "m" }, false,
    async () => enabled ? sourceKey : undefined);
  try {
    const send = (model: string, key: string = relay.token, input: Record<string, unknown> = {}) => fetch(`${relay.baseUrl}/responses`, {
      method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model, ...input }),
    });
    expect((await send("m", "other-token")).status).toBe(401);
    expect((await send("other-model")).status).toBe(403);
    expect((await send("m", relay.token, { previous_response_id: "foreman-response" })).status).toBe(403);
    const response = await send("m");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "[REDACTED]" });
    enabled = false;
    expect((await send("m")).status).toBe(403);
    expect(calls).toEqual([{ path: "/v1/responses", key: `Bearer ${sourceKey}`, body: { model: "m", store: false } }]);
  } finally {
    relay.close();
    provider.stop(true);
  }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} HTTP configures, binds, delegates and revokes a named Operator profile`, async () => {
    const storageRoot = mkdtempSync(join(tmpdir(), "mao-operator-profile-"));
    const app = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot, dispatchWork: false })
      : createAsyncApp({ root: storageRoot, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: storageRoot, MAO_SQLITE_DSN: "sqlite://:memory:" } });
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Named profiles" });
      const operator = await store.createBusinessUnit({ ...unit, businessSystemId: system.id, profileId: undefined });
      const call = (path: string, method: string, body?: unknown) => app.fetch(new Request(`http://localhost${path}`, {
        method, ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }));
      const configure = (body: Record<string, unknown>) => call("/api/web/harnesses/configure", "POST", {
        runtime: "codex", model: "fixture", base_url: "https://fixture.example/v1", execution_mode: "native_host", ...body,
      });
      expect((await configure({ role: "foreman", api_key: "test-foreman-key" })).status).toBe(200);
      expect((await configure({ role: "operator", profile_id: unit.profileId, api_key_profile_id: "foreman:codex" })).status).toBe(400);
      expect((await configure({ role: "operator", profile_id: unit.profileId })).status).toBe(200);
      const directory = await call("/api/web/harnesses/profiles", "GET");
      expect(directory.status).toBe(200);
      const entries = await directory.text();
      expect(entries).toContain(unit.profileId!);
      expect(entries).not.toContain("test-foreman-key");
      const path = `/api/v1/business-systems/${system.id}/units/${operator.id}`;
      const wrongRole = await call(`${path}/binding`, "PATCH", { harness_runtime: "codex", profile_id: "foreman:codex" });
      expect(wrongRole.status).toBe(409);
      const bound = await call(`${path}/binding`, "PATCH", { harness_runtime: "codex", profile_id: unit.profileId });
      expect(bound.status).toBe(200);
      expect(await bound.json()).toMatchObject({ before: { profileId: "foreman:codex" }, binding: { profileId: unit.profileId, effectiveModel: "fixture" } });
      const delegationPath = `${path}/credential-delegations/${encodeURIComponent(unit.profileId!)}`;
      const granted = await call(`${delegationPath}/delegate`, "POST", { source_profile_id: "foreman:codex" });
      expect(granted.status).toBe(200);
      expect(await granted.json()).toMatchObject({ status: "active", unitId: operator.id, profileId: unit.profileId });
      const revoked = await call(`${delegationPath}/revoke`, "POST", {});
      expect(revoked.status).toBe(200);
      expect(await revoked.json()).toMatchObject({ status: "revoked" });
    } finally {
      await app.shutdown();
      rmSync(storageRoot, { recursive: true, force: true });
    }
  });
}
