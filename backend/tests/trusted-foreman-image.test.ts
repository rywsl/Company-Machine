import { describe, expect, test } from "bun:test";
import { defaultTrustedForemanImage, discoverTrustedForemanImage, isTestFixtureForemanImage, managedForemanImageCandidate } from "../src/trusted-foreman-image";

describe("trusted Foreman image discovery", () => {
  test("only names a managed image for the selected Harness runtime", () => {
    expect(managedForemanImageCandidate("codex")).toBe("localhost/mao-managed/foreman-codex:latest");
    expect(managedForemanImageCandidate("mao-test/operator")).toBeUndefined();
    expect(managedForemanImageCandidate(undefined)).toBeUndefined();
  });

  test("does not discover the operator test fixture as a trusted Foreman image", () => {
    expect(discoverTrustedForemanImage({ NODE_ENV: "production", MAO_PODMAN_EXECUTABLE: "definitely-missing-podman" } as NodeJS.ProcessEnv, "codex")).toBeUndefined();
  });

  test("recognizes legacy fixture images already stored in a profile", () => {
    expect(isTestFixtureForemanImage("localhost/mao-test/operator@sha256:" + "a".repeat(64))).toBe(true);
    expect(isTestFixtureForemanImage("localhost/mao-managed/foreman-codex@sha256:" + "a".repeat(64))).toBe(false);
  });

  test("rejects a test fixture even when supplied as the default image", () => {
    const env = {
      NODE_ENV: "production",
      MAO_TRUSTED_FOREMAN_IMAGE: "localhost/mao-test/operator@sha256:" + "a".repeat(64),
    } as NodeJS.ProcessEnv;
    expect(defaultTrustedForemanImage(env)).toBeUndefined();
  });
});
