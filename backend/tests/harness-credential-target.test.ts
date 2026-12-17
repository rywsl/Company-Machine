import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";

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
