import { expect, test } from "bun:test";
import { thinkingCapabilities, rememberThinkingOptions } from "../src/thinking-capabilities";

test("keeps the latest GPT effort options for gpt-6.2-astra", () => {
  expect(thinkingCapabilities({ runtime: "codex", model: "gpt-6.2-astra", base_url: "https://api.openai.com/v1" }).options)
    .toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
});

test("inherits the latest GPT family effort options for an unregistered model", () => {
  expect(thinkingCapabilities({ runtime: "codex", model: "gpt-6.3-astra", base_url: "https://api.openai.com/v1" }).options)
    .toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
});

test("keeps GPT effort options on a compatible custom endpoint", () => {
  expect(thinkingCapabilities({ runtime: "codex", model: "gpt-6.2-astra", base_url: "https://gateway.example/v1" }).options)
    .toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
});

test("does not let an empty Harness advertisement hide static GPT options", () => {
  const target = { runtime: "codex", model: "gpt-6.2-astra", base_url: "https://api.openai.com/v1?fixture=empty" };
  rememberThinkingOptions(target, []);
  expect(thinkingCapabilities(target).options).toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
});
