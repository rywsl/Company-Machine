import { expect, test } from "bun:test";
import { defaultPlatformSettings } from "../../backend/src/platform-settings";
import { containerNetwork, credentialDraft, harnessChanged, harnessDraft, visibleVerification } from "../src/harness-settings";
import type { HarnessProfile } from "../src/types";

const platform = (provider: "local" | "podman" | "kiri") => ({
  platform_settings: defaultPlatformSettings({ MAO_CONTAINER_RUNTIME: provider }),
  harnesses: [{ id: "codex", name: "Codex", enabled: true, execution_scope: "container" as const }],
});
const foreman: HarnessProfile = {
  id: "foreman:codex", role: "foreman", runtime: "codex", model: "supervisor",
  base_url: "https://foreman.example", api_key_configured: true, execution_mode: "trusted_container",
  network: "none", verification: { state: "verified" },
};
const operator: HarnessProfile = {
  ...foreman, id: "operator:codex", role: "operator", model: "shared", base_url: "https://operator.example",
};

test("the network control follows the effective host, bridged Foreman and configurable Operator modes", () => {
  for (const provider of ["local", "podman", "kiri"] as const) {
    const settings = platform(provider);
    const local = provider === "local";
    const supervisor = harnessDraft(settings, "foreman", "codex", foreman);
    expect(containerNetwork("foreman", local, supervisor.form)).toBe(local ? undefined : "bridge");
    for (const network of ["bridge", "egress", "none"]) {
      const worker = harnessDraft(settings, "operator", "codex", { ...operator, network });
      expect(containerNetwork("operator", local, worker.form)).toBe(local ? undefined : network);
      const native = { ...worker.form, execution_mode: "native_host" };
      expect(containerNetwork("operator", false, native)).toBeUndefined();
      expect(containerNetwork("foreman", true, worker.form)).toBeUndefined();
    }
  }
});

test("Vault switches discard secrets and fill only the selected shared role and Harness", () => {
  const named = { ...operator, id: "operator:codex:review", model: "review", base_url: "https://review.example" };
  const other = { ...operator, id: "operator:claude-code", runtime: "claude-code", model: "writer", base_url: "https://writer.example" };
  const settings = { foreman: { profile: foreman }, harness_profiles: [named, other, operator] };
  let draft = credentialDraft(settings, "foreman", "codex");
  expect(draft).toMatchObject({ model: "supervisor", baseUrl: "https://foreman.example" });
  draft.value = "fixture-only";
  draft.model = "edited";
  draft = credentialDraft(settings, "operator", draft.runtime);
  expect(draft).toEqual({ role: "operator", runtime: "codex", model: "shared", baseUrl: "https://operator.example", value: "" });
  draft.value = "fixture-only";
  draft = credentialDraft(settings, draft.role, "claude-code");
  expect(draft).toMatchObject({ model: "writer", baseUrl: "https://writer.example", value: "" });
  expect(credentialDraft(settings, "foreman", draft.runtime)).toMatchObject({ model: "", baseUrl: "", value: "" });
  expect(credentialDraft({ ...settings, harness_profiles: [named] }, "operator", "codex"))
    .toMatchObject({ model: "", baseUrl: "", value: "" });
});

test("verification belongs to the saved connection and becomes usable again after reverting changes", () => {
  const settings = platform("podman");
  const saved = harnessDraft(settings, "operator", "codex", operator);
  const current = harnessDraft(settings, "operator", "codex", operator);
  expect(harnessChanged(saved, current, "")).toBe(false);
  for (const [field, value] of Object.entries({
    model: "edited", base_url: "https://other.example", interface_type: "anthropic", execution_mode: "native_host",
    network: "egress", thinking_effort: "high", context: "1024", image: "example/image", harness_access: "standard",
  })) {
    const edited = { ...current, form: { ...current.form, [field]: value } };
    expect(harnessChanged(saved, edited, "")).toBe(true);
    expect(harnessChanged(saved, { ...edited, form: { ...saved.form } }, "")).toBe(false);
  }
  expect(harnessChanged(saved, current, "fixture-key")).toBe(true);
  expect(harnessChanged(saved, { ...current, apiKeySource: "" }, "")).toBe(true);
  expect(harnessChanged(saved, { ...current, profileName: "review" }, "")).toBe(true);
  const afterSave = harnessDraft(settings, "operator", "codex", { ...operator, model: "edited" });
  expect(harnessChanged(afterSave, { ...current, form: { ...current.form, model: "edited" } }, "")).toBe(false);
});

test("verification hides stale results during edits and follows the newest direct or streamed result", () => {
  const first = { state: "verified", checked_at: "2026-01-01T00:00:01Z" };
  const request = { state: "requested", checkedAt: "2026-01-01T00:00:02Z" };
  const result = { state: "failed", checkedAt: "2026-01-01T00:00:03Z" };
  expect(visibleVerification(false, first, request)).toEqual(request);
  expect(visibleVerification(false, result, request)).toEqual(result);
  expect(visibleVerification(true, first, request)).toBeUndefined();
  expect(visibleVerification(true, result)).toBeUndefined();
});

test("local login and API key profiles remain distinct even with the same runtime and model", () => {
  const settings = platform("local");
  const login = harnessDraft(settings, "foreman", "codex", { ...foreman, base_url: "", api_key_configured: false });
  const key = harnessDraft(settings, "foreman", "codex", { ...foreman, base_url: "" });
  expect(login.localMode).toBe(true);
  expect(key.localMode).toBe(false);
  expect(key.apiKeySource).toBe("foreman:codex");
  expect(harnessChanged(login, { ...login, localMode: false }, "")).toBe(true);
  expect(harnessChanged(key, login, "")).toBe(true);
  const unconfigured = harnessDraft(settings, "foreman", "codex");
  expect(unconfigured).toMatchObject({ localMode: true, form: { execution_mode: "native_host", model: "default", image: "" } });
});
