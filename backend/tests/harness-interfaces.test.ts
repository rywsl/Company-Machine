import { expect, test } from "bun:test";
import { discoverModelCatalog, modelHarnessCandidates } from "../src/harness-interfaces";
import { orderCatalogModels } from "../../frontend/src/model-catalog-order";

const originalFetch = globalThis.fetch;

test("model pickers keep catalog details and rank numeric generations and capability tiers in old caches", () => {
  const models = ["codex-auto-review", "gpt-4o-audio-preview", "gpt-5.2-2025-12-11", "gpt-5.2", "gpt-6.2-sol", "gpt-6.10-mini",
    "gpt-6.10", "gpt-6.2-astra"].map(id => ({ id, displayName: "Catalog " + id }));
  const ordered = orderCatalogModels(models, [{ id: "gpt-6.2-sol", displayName: "Saved ID" }]);
  expect(ordered.map(model => model.id)).toEqual(["gpt-6.10", "gpt-6.10-mini", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-5.2",
    "gpt-5.2-2025-12-11", "codex-auto-review", "gpt-4o-audio-preview"]);
  expect(ordered.find(model => model.id === "gpt-6.2-sol")).toBe(models[4]);
});

test("model pickers compare release dates across families without letting a missing date bury a newer generation", () => {
  const models = [{ id: "claude-opus-4-8", releasedAt: "2026-06-01" }, { id: "gpt-5.2", releasedAt: "2025-12-11" },
    { id: "claude-opus-4-10" }, { id: "custom-b" }, { id: "custom-a" }];
  expect(orderCatalogModels(models).map(model => model.id)).toEqual(["claude-opus-4-10", "claude-opus-4-8", "gpt-5.2", "custom-b", "custom-a"]);
});

test("discovers OpenAI-compatible models and selects Codex for GPT models", async () => {
  try {
    const requests: string[] = [];
    globalThis.fetch = (async (input) => {
      requests.push(String(input));
      return Response.json({ data: [
        { id: "gpt-5-codex", created: 1754611200 },
        { id: "deepseek-chat", created: 1754697600 },
        { id: "invalid-timestamp", created: 999999999999999 },
        { id: "string-timestamp", created: "1754697600" },
        { id: "missing-timestamp" },
      ] });
    }) as typeof fetch;
    const catalog = await discoverModelCatalog({ interfaceType: "openai", baseUrl: "https://gateway.example/v1", apiKey: "secret" });
    expect(requests[0]).toBe("https://gateway.example/v1/models");
    expect(catalog.models.map(({ id }) => id)).toEqual(["gpt-5-codex", "deepseek-chat", "invalid-timestamp", "string-timestamp", "missing-timestamp"]);
    expect(catalog.models[0]).toMatchObject({ id: "gpt-5-codex", releasedAt: "2025-08-08T00:00:00.000Z", candidates: [{ runtime: "codex", confidence: "high" }] });
    expect(catalog.models[1].candidates[0]?.runtime).toBe("deepseek-harness");
    expect(catalog.models[1].releasedAt).toBe("2025-08-09T00:00:00.000Z");
    for (const model of catalog.models.slice(2)) expect(model).not.toHaveProperty("releasedAt");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes Anthropic and Gemini model response shapes", async () => {
  try {
    let response = Response.json({ data: [
      { id: "claude-sonnet-4", display_name: "Claude Sonnet", created_at: "2025-05-22T09:30:00+02:30" },
      { id: "invalid-calendar-date", created_at: "2025-02-30T00:00:00Z" },
      { id: "missing-time-zone", created_at: "2025-05-22T09:30:00" },
    ] });
    globalThis.fetch = (async () => response) as typeof fetch;
    const anthropic = await discoverModelCatalog({ interfaceType: "anthropic", baseUrl: "https://gateway.example", apiKey: "secret" });
    expect(anthropic.models[0]).toMatchObject({ id: "claude-sonnet-4", displayName: "Claude Sonnet",
      releasedAt: "2025-05-22T07:00:00.000Z", candidates: [{ runtime: "claude-code" }] });
    for (const model of anthropic.models.slice(1)) expect(model).not.toHaveProperty("releasedAt");

    response = Response.json({ models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini Pro", created: 1754697600 }] });
    const gemini = await discoverModelCatalog({ interfaceType: "gemini", baseUrl: "https://gateway.example", apiKey: "secret" });
    expect(gemini.models[0]).toMatchObject({ id: "gemini-2.5-pro", displayName: "Gemini Pro", candidates: [{ runtime: "antigravity-cli" }] });
    expect(gemini.models[0]).not.toHaveProperty("releasedAt");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uses a deterministic OpenAI-compatible fallback for unknown models", () => {
  expect(modelHarnessCandidates("vendor/custom-model", "openai")[0]).toMatchObject({ runtime: "codex", confidence: "low" });
});
