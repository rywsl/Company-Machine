import { fromPackageSource, packageSources, domesticRegistry, internationalRegistry } from "../src/harness-adapters";
import { describe, expect, test } from "bun:test";
import { PodmanProvider } from "../runtime/podman";
import { defaultTrustedForemanImage, discoverTrustedForemanImage, ensureManagedForemanImage, HarnessImageWaits, isTestFixtureForemanImage, managedForemanImageCandidate, ManagedHarnessImageResolver, needsManagedImageUpgrade } from "../src/trusted-foreman-image";

describe("trusted Foreman image discovery", () => {
  test("image waits separate candidate probes and reset only for effective runtime changes", () => {
    const waits = new HarnessImageWaits({ provider: "podman" });
    const profile = { id: "profile", role: "foreman", runtime: "codex" };
    const check = (image: string, candidate = false) => waits.changed(profile, new Error("offline"), image, candidate);
    expect(check("first")).toBe(true);
    expect(check("candidate", true)).toBe(true);
    waits.ready(profile.id, true);
    waits.refresh({ provider: "podman", kiriSocket: "/unused" });
    expect(check("first")).toBe(false);
    expect(check("second")).toBe(true);
    waits.refresh({ provider: "podman", podmanExecutable: "/different/podman" });
    expect(check("second")).toBe(true);
    waits.refresh({ provider: "kiri" });
    expect(check("second")).toBe(true);
    waits.refresh({ provider: "kiri", kiriSocket: "/new/socket" });
    expect(check("second")).toBe(true);
  });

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
    const id = `sha256:${"a".repeat(64)}`;
    const repository = "localhost/mao-managed/foreman-codex";
    let executablePresent = true;
    const provider = new PodmanProvider({ executable: "podman-fixture", runner: async (argv) => {
      calls.push(argv);
      if (argv[1] === "image") return { exitCode: 0, stdout: new TextEncoder().encode(JSON.stringify({
        Id: id, Digest: digest, RepoDigests: [repository + "@" + digest], RepoTags: [tag, repository + ":" + digest.replace(":", "-")],
      })), stderr: new Uint8Array() };
      if (argv[1] === "run") return { exitCode: executablePresent ? 0 : 127, stdout: new Uint8Array(), stderr: new Uint8Array() };
      throw new Error(`Unexpected Podman command ${argv[1]}`);
    } });
    expect(await ensureManagedForemanImage(provider, "codex")).toBe(`${repository}@${digest}`);
    expect(calls.map((argv) => argv[1])).toEqual(["image", "run"]);
    expect(calls[0].at(-1)).toBe(tag);
    expect(calls[1]).toContain(id);
    expect(calls[1]).toContain("--network");
    expect(calls[1]).toContain('test -x /usr/local/bin/bun && ! command -v node && command -v "$1"');
    expect(calls[1].at(-1)).toBe("codex-acp");

    executablePresent = false;
    expect(await provider.findLocalImageWithExecutable(tag, "codex-acp")).toBeUndefined();
  });

  test("rebuilds legacy Node Harness images only for mutable managed profiles", async () => {
    const tag = managedForemanImageCandidate("codex")!;
    const repository = tag.split(":acp")[0];
    const old = repository + "@sha256:" + "a".repeat(64);
    const current = repository + "@sha256:" + "b".repeat(64);
    const profile = { runtime: "codex", imageOrigin: "managed" as const, image: old };
    let builds = 0;
    const resolver = new ManagedHarnessImageResolver(Object.assign(new PodmanProvider(), {
      async findLocalImageWithExecutable(reference: string, executable: string, options?: { managedBun: boolean }) {
        expect(executable).toBe("codex-acp");
        if (reference === current) return options?.managedBun ? current : undefined;
        if (reference === old || reference === tag) return options?.managedBun ? undefined : old;
      },
      async buildImage(_context: string, candidate: string) {
        expect(candidate).toBe(tag);
        builds++;
        return current;
      },
    }));
    expect(await resolver.resolve({ ...profile, imageOrigin: "pinned" }, "codex-acp")).toBe(old);
    expect(await resolver.resolve(profile, "codex-acp", { frozen: true })).toBe(old);
    expect(builds).toBe(0);
    const country = process.env.MAO_GEOIP_COUNTRY;
    try {
      process.env.MAO_GEOIP_COUNTRY = "US";
      expect(await resolver.resolve(profile, "codex-acp")).toBe(current);
    } finally {
      if (country === undefined) delete process.env.MAO_GEOIP_COUNTRY;
      else process.env.MAO_GEOIP_COUNTRY = country;
    }
    expect(builds).toBe(1);
  });

  test("resolves a rotated managed pin once per concurrent dispatch and keeps explicit or frozen pins exact", async () => {
    const tag = managedForemanImageCandidate("codex")!;
    const oldPin = tag.split(":acp")[0] + "@sha256:" + "1".repeat(64);
    const newPin = tag.split(":acp")[0] + "@sha256:" + "2".repeat(64);
    const profile = { runtime: "codex", imageOrigin: "managed" as const, image: oldPin };
    const inspected: string[] = [];
    const resolver = new ManagedHarnessImageResolver(Object.assign(new PodmanProvider(), {
      async findLocalImageWithExecutable(reference: string) {
        inspected.push(reference);
        return reference === tag ? newPin : undefined;
      },
    }));
    const pending = resolver.resolve(profile, "codex-acp");
    expect(resolver.resolve(profile, "codex-acp")).toBe(pending);
    expect(await pending).toBe(newPin);
    expect(inspected).toEqual([oldPin, tag]);
    inspected.length = 0;
    await expect(resolver.resolve({ ...profile, imageOrigin: "pinned" }, "codex-acp")).rejects.toThrow(oldPin);
    await expect(resolver.resolve(profile, "codex-acp", { frozen: true })).rejects.toThrow(oldPin);
    await expect(resolver.resolve({ runtime: "codex", image: oldPin }, "codex-acp")).rejects.toThrow(oldPin);
    expect(inspected).toEqual([oldPin, oldPin, oldPin]);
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
