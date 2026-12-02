import { fromPackageSource, packageSources, domesticRegistry, internationalRegistry } from "../src/harness-adapters";
import { describe, expect, test } from "bun:test";
import { PodmanProvider } from "../runtime/podman";
import { defaultTrustedForemanImage, discoverTrustedForemanImage, ensureManagedForemanImage, isTestFixtureForemanImage, managedForemanImageCandidate, needsManagedImageUpgrade } from "../src/trusted-foreman-image";

describe("trusted Foreman image discovery", () => {
  test("only names a managed image for the selected Harness runtime", () => {
    expect(managedForemanImageCandidate("codex")).toBe("localhost/mao-managed/foreman-codex:acp");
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

  test("migrates the old automatically selected digest and keeps explicit pins", () => {
    const repository = "localhost/mao-managed/foreman-codex";
    const digest = `sha256:${"a".repeat(64)}`;
    const legacy = { reason: "平台自动选择本机已安装的固定摘要镜像" };
    expect(needsManagedImageUpgrade("codex", `${repository}@${digest}`, legacy)).toBe(true);
    expect(needsManagedImageUpgrade("codex", `${repository}:latest@${digest}`)).toBe(true);
    expect(needsManagedImageUpgrade("codex", `${repository}:acp@${digest}`, legacy)).toBe(false);
    expect(needsManagedImageUpgrade("codex", `${repository}@${digest}`)).toBe(false);
    expect(needsManagedImageUpgrade("codex", `registry.example/foreman@${digest}`, legacy)).toBe(false);
  });

  test("reuses an installed managed image only when it contains the declared ACP executable", async () => {
    const calls: string[][] = [];
    const tag = "localhost/mao-managed/foreman-codex:acp";
    const digest = `sha256:${"b".repeat(64)}`;
    let executablePresent = true;
    const provider = new PodmanProvider({ executable: "podman-fixture", runner: async (argv) => {
      calls.push(argv);
      if (argv[1] === "image") return { exitCode: 0, stdout: new TextEncoder().encode(digest), stderr: new Uint8Array() };
      if (argv[1] === "run") return { exitCode: executablePresent ? 0 : 127, stdout: new Uint8Array(), stderr: new Uint8Array() };
      throw new Error(`Unexpected Podman command ${argv[1]}`);
    } });
    expect(await ensureManagedForemanImage(provider, "codex")).toBe(`${tag}@${digest}`);
    expect(calls.map((argv) => argv[1])).toEqual(["image", "run"]);
    expect(calls[0].at(-1)).toBe(tag);
    expect(calls[1]).toContain(digest);
    expect(calls[1]).toContain("--network");
    expect(calls[1].at(-1)).toBe("codex-acp");

    executablePresent = false;
    expect(await provider.findLocalImageWithExecutable(tag, "codex-acp")).toBeUndefined();
  });

  test("rejects a test fixture even when supplied as the default image", () => {
    const env = {
      NODE_ENV: "production",
      MAO_TRUSTED_FOREMAN_IMAGE: "localhost/mao-test/operator@sha256:" + "a".repeat(64),
    } as NodeJS.ProcessEnv;
    expect(defaultTrustedForemanImage(env)).toBeUndefined();
  });
});

test("retries the other package registry and preserves the chosen release", async () => {
  for (const preferred of [internationalRegistry, domesticRegistry]) {
    const sources = packageSources(preferred);
    const attempted: string[] = [];
    const release = await fromPackageSource(sources, async source => {
      attempted.push(source);
      if (source === preferred) throw new Error("simulated network outage");
      return "locked-package";
    });
    expect(release).toBe("locked-package");
    expect(attempted).toEqual([preferred, preferred === domesticRegistry ? internationalRegistry : domesticRegistry]);
  }
});
