import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import { operatorCredentialKey } from "../src/operator-credential-delegation";

test("Vault rotation targets the shared role and runtime without modifying a named Operator profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-vault-target-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const role = "operator";
    const runtime = "codex";
    const namedId = "operator:codex:review";
    const sharedId = "operator:codex";
    const named = await store.saveHarnessProfile({ id: namedId, role, runtime, secret_ref: "vault://fixture/named",
      base_url: "https://review.example", model: "review", execution_mode: "native_host" });
    const rotate = async (patch: Record<string, string>) => {
      const response = await app.fetch(new Request("http://localhost/api/v1/harnesses/credentials", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role, runtime, value: "fixture-only-credential", ...patch }),
      }));
      expect(response.status).toBe(200);
      const body = await response.json() as { profile: Record<string, unknown> };
      expect(JSON.stringify(body)).not.toContain("fixture-only-credential");
      expect(body.profile).toMatchObject({ id: sharedId, role, runtime, api_key_configured: true });
      expect((await store.listHarnessProfiles()).find(item => item.id === namedId)).toEqual(named);
      expect(await store.getHarnessProfileSecretRef(namedId)).toBe("vault://fixture/named");
      return body.profile;
    };
    const shared = await rotate({ model: "shared", base_url: "https://shared.example" });
    const firstKey = await store.getHarnessProfileSecretRef(sharedId);
    expect(firstKey).toBeTruthy();
    await store.saveHarnessProfile({ ...shared, verification: { state: "verified" } });
    const rotated = await rotate({});
    expect(rotated).toMatchObject({ model: "shared", base_url: "https://shared.example" });
    expect(rotated.verification).toBeUndefined();
    expect(await store.getHarnessProfileSecretRef(sharedId)).not.toBe(firstKey);
    expect(await rotate({ base_url: "" })).toMatchObject({ model: "shared", base_url: "" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

const defaults = { runtime: "codex", role: "operator", model: "fixture", base_url: "https://fixture.example/v1" };
const target = "operator:codex:review";
const source = "operator:codex";
const foreman = "foreman:codex";
const denied = [400, 409];

async function credentialFixture(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-credential-card-"));
  const app = mode === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
    : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const request = async (path: string, body?: object, statuses = [200]) => {
    const response = await app.fetch(new Request(`http://localhost${path}`, body && {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const text = await response.text();
    expect(text).not.toContain("fixture-secret-");
    expect(text).not.toContain("vault://");
    expect(statuses).toContain(response.status);
    return JSON.parse(text);
  };
  const configure = (patch: object) => request("/api/web/harnesses/configure", { ...defaults, execution_mode: "native_host", ...patch });
  const prompt = async (profile_id: string, base_url = defaults.base_url) => {
    const { id, card } = await request("/api/v1/harnesses/credential-prompts", { ...defaults, profile_id, base_url }, [201]);
    expect(card.payload.profile_id).toBe(profile_id);
    return id as string;
  };
  const claim = async (id: string) => {
    const path = `/api/v1/human-actions/${id}`;
    const { items } = await request(`${path}/credential-options`);
    const { claimToken } = await request(`${path}/claim`, {});
    const answer = (answer: object, statuses = [200], claim_token = claimToken) => request(`${path}/answer`, { claim_token, answer }, statuses);
    return { items, answer };
  };
  const ref = async (id: string) => "getHarnessProfileSecretRef" in store ? store.getHarnessProfileSecretRef(id)
    : store.listHarnessProfiles().find(profile => profile.id === id)?.secretRef;
  const close = async () => {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  };
  return { store, request, configure, prompt, claim, ref, close, secret: app.storage.secret };
}

for (const mode of ["sync", "async"] as const) describe(mode, () => {
  test("credential cards reuse only matching Harness keys and isolate subsequent rotation", async () => {
    const { store, request, configure, prompt, claim, ref, secret, close } = await credentialFixture(mode);
    try {
      await configure({ api_key: "fixture-secret-source" });
      await configure({ role: "foreman", api_key: "fixture-secret-foreman" });
      await configure({ runtime: "pi", api_key: "fixture-secret-other" });
      const image = `fixture/review@sha256:${"a".repeat(64)}`;
      await configure({ profile_id: target, execution_mode: "trusted_container", image, network: "none", harness_access: "full_container" });
      const before = await store.listHarnessProfiles();
      await request("/api/v1/harnesses/credential-prompts", { ...defaults, profile_id: "operator:pi:review" }, [400]);
      const cardId = await prompt(target);
      const { items, answer } = await claim(cardId);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ profile_id: source, base_url: defaults.base_url, model: defaults.model });
      const choice = { api_key_profile_id: source, base_url: defaults.base_url, model: "review" };
      await answer(choice, [409], "bad-token");
      await answer({ value: "fixture-secret-unclaimed" }, [409], "bad-token");
      for (const patch of [{ value: "fixture-secret-mixed" }, { api_key_profile_id: undefined }, { api_key_profile_id: target },
        { api_key_profile_id: "operator:pi" }, { api_key_profile_id: foreman }, { base_url: "https://fixture.example/v2" }]) {
        await answer({ ...choice, ...patch }, denied);
      }
      const original = await ref(source);
      expect(original).toBeTruthy();
      await secret.delete(original!);
      expect((await request(`/api/v1/human-actions/${cardId}/credential-options`)).items).toHaveLength(0);
      await answer(choice, denied);
      expect(await store.listHarnessProfiles()).toEqual(before);
      await secret.put(original!, "fixture-secret-source");
      await answer(choice);
      expect(await ref(target)).toBe(original);
      expect((await store.listHarnessProfiles()).find(p => p.id === target)).toMatchObject({
        image, network: "none", model: "review", ...(mode === "sync" ? { harnessAccess: "full_container" } : { harness_access: "full_container" }),
      });
      const next = await store.createHumanActionCard({ kind: "harness_credential", title: "Rotate", summary: "Review",
        payload: { ...defaults, profile_id: target }, idempotencyKey: "review-rotate" });
      await (await claim(next.id)).answer({ value: "fixture-secret-new" });
      expect(await secret.get((await ref(target))!)).toBe("fixture-secret-new");
      expect(await secret.get((await ref(source))!)).toBe("fixture-secret-source");
      await configure({ profile_id: "operator:codex:official", base_url: "", api_key: "fixture-secret-default" });
      const official = await claim(await prompt("operator:codex:fresh", ""));
      await official.answer({ api_key_profile_id: "operator:codex:official", base_url: "" });
      expect(await ref("operator:codex:fresh")).toBe(await ref("operator:codex:official"));
    } finally { await close(); }
  });

  test("credential cards delegate a matching Foreman key only to the selected bound Operator", async () => {
    const { store, request, configure, prompt, claim, ref, close } = await credentialFixture(mode);
    try {
      await configure({ role: "foreman", api_key: "fixture-secret-foreman" });
      const system = await store.createBusinessSystem({ name: "Review system" });
      const other = "operator:codex:other";
      const incompatible = "operator:codex:incompatible";
      for (const profileId of [target, other, incompatible]) {
        await configure({ profile_id: profileId, interface_type: profileId === incompatible ? "anthropic" : "openai" });
        await store.createBusinessUnit({ id: profileId.split(":")[2], profileId, businessSystemId: system.id,
          kind: "operator", name: profileId, status: "ready", harnessRuntime: "codex", metadata: {} });
      }
      const before = await store.listHarnessProfiles();
      const grant = async (id: string) => (await store.getPlatformRecord(operatorCredentialKey(id)))?.value;
      const { items, answer } = await claim(await prompt(target));
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ profile_id: foreman, delegation: {
        unit_id: "review", profile_id: target, system_id: system.id, unit_name: target, system_name: system.name,
      } });
      const choice = { api_key_profile_id: foreman, model: defaults.model, base_url: defaults.base_url, delegate_unit_id: "review", delegate_profile_id: target };
      for (const patch of [{ delegate_profile_id: other, delegate_unit_id: "other" }, { delegate_unit_id: "other" },
        { model: "other" }, { base_url: "https://other.example/v1" }]) await answer({ ...choice, ...patch }, denied);
      expect(await grant(target)).toBeUndefined();
      expect(await grant(other)).toBeUndefined();
      await answer(choice);
      expect(await grant(target)).toMatchObject({ status: "active", unitId: "review", profileId: target, sourceProfileId: foreman });
      await request(`/api/v1/business-systems/${system.id}/units/review/credential-delegations/${encodeURIComponent(target)}/revoke`, {});
      expect(await grant(target)).toMatchObject({ status: "revoked" });
      const legacy = await store.createHumanActionCard({ kind: "harness_credential", title: "Legacy", summary: "Shared",
        payload: defaults, idempotencyKey: "legacy" });
      const unscoped = await claim(legacy.id);
      expect(unscoped.items).toHaveLength(2);
      await unscoped.answer({ ...choice, delegate_unit_id: "incompatible", delegate_profile_id: incompatible }, denied);
      expect(await grant(incompatible)).toBeUndefined();
      await unscoped.answer({ ...choice, delegate_unit_id: "other", delegate_profile_id: other });
      expect(await grant(other)).toMatchObject({ status: "active", unitId: "other", profileId: other });
      expect(await store.listHarnessProfiles()).toEqual(before);
      for (const id of [source, target, other]) expect(await ref(id)).toBeUndefined();
      // A later explicit choice of an Operator key must supersede the relay on just that profile.
      await configure({ api_key: "fixture-secret-direct" });
      const direct = await claim(await prompt(other));
      await direct.answer({ api_key_profile_id: source, base_url: defaults.base_url, model: defaults.model });
      expect(await ref(other)).toBe(await ref(source));
      expect(await grant(other)).toBeUndefined();
      expect(await grant(target)).toMatchObject({ status: "revoked" });
    } finally { await close(); }
  });
});
