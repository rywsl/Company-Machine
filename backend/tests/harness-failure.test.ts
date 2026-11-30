import { describe, expect, test } from "bun:test";
import { harnessRetryDelayMs, isTransientHarnessFailure } from "../src/harness-failure";

describe("Harness transient failure handling", () => {
  test("recognizes reconnectable transport failures", () => {
    expect(isTransientHarnessFailure("stream disconnected before completion")).toBe(true);
    expect(isTransientHarnessFailure("ECONNRESET while reading the response")).toBe(true);
    expect(isTransientHarnessFailure("502 Bad Gateway")).toBe(true);
    expect(isTransientHarnessFailure("Reconnecting... 1/5")).toBe(true);
  });

  test("keeps MAO, configuration and permission failures terminal", () => {
    expect(isTransientHarnessFailure("SESSION_TIMEOUT")).toBe(false);
    expect(isTransientHarnessFailure("session resume rejected by Harness")).toBe(false);
    expect(isTransientHarnessFailure("harness-not-configured")).toBe(false);
    expect(isTransientHarnessFailure("permission denied by provider")).toBe(false);
    expect(isTransientHarnessFailure("response.completed")).toBe(false);
  });

  test("uses bounded exponential retry delays", () => {
    expect(harnessRetryDelayMs(1)).toBe(250);
    expect(harnessRetryDelayMs(2)).toBe(500);
    expect(harnessRetryDelayMs(5)).toBe(4_000);
    expect(harnessRetryDelayMs(20)).toBe(4_000);
  });
});
