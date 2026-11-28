import { expect, test } from "bun:test";
import { discoverModelCatalog, modelHarnessCandidates } from "../src/harness-interfaces";

const originalFetch = globalThis.fetch;

test("discovers OpenAI-compatible models and selects Codex for GPT models", async () => {
  try {
    const requests: string[] = [];
    globalThis.fetch = (async (input) => {
      requests.push(String(input));
      return new Response(JSON.stringify({ data: [{ id: "gpt-5-codex" }, { id: "deepseek-chat" }] }), { status: 200 });
    }) as typeof fetch;
    const catalog = await discoverModelCatalog({ interfaceType: "openai", baseUrl: "https://gateway.example/v1", apiKey: "secret" });
    expect(requests[0]).toBe("https://gateway.example/v1/models");
    expect(catalog.models[0]).toMatchObject({ id: "gpt-5-codex", candidates: [{ runtime: "codex", confidence: "high" }] });
    expect(catalog.models[1].candidates[0]?.runtime).toBe("deepseek-harness");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes Anthropic and Gemini model response shapes", async () => {
  try {
    let response = new Response(JSON.stringify({ data: [{ id: "claude-sonnet-4", display_name: "Claude Sonnet" }] }), { status: 200 });
    globalThis.fetch = (async () => response) as typeof fetch;
    const anthropic = await discoverModelCatalog({ interfaceType: "anthropic", baseUrl: "https://gateway.example", apiKey: "secret" });
    expect(anthropic.models[0]).toMatchObject({ id: "claude-sonnet-4", displayName: "Claude Sonnet", candidates: [{ runtime: "claude-code" }] });

    response = new Response(JSON.stringify({ models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini Pro" }] }), { status: 200 });
    const gemini = await discoverModelCatalog({ interfaceType: "gemini", baseUrl: "https://gateway.example", apiKey: "secret" });
    expect(gemini.models[0]).toMatchObject({ id: "gemini-2.5-pro", displayName: "Gemini Pro", candidates: [{ runtime: "antigravity-cli" }] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uses a deterministic OpenAI-compatible fallback for unknown models", () => {
  expect(modelHarnessCandidates("vendor/custom-model", "openai")[0]).toMatchObject({ runtime: "codex", confidence: "low" });
});
