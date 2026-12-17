import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContainerProvider } from "../runtime/podman";
import { releaseDirectory } from "../src/harness-adapters";
import { buildLatestHarnessImage } from "../src/harness-image-upgrade";

const sha512 = Buffer.alloc(64).fill(17).toString("base64");
const sha256 = "c".repeat(64);
const version = "99.1.2";
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const pin = (runtime: string) => "localhost/mao-managed/foreman-" + runtime + "@sha256:" + sha256;

function provider(overrides: Partial<ContainerProvider> = {}) {
  return {
    buildImage: async (_context: string, _tag: string, args: Record<string, string>) => pin(args.HARNESS_RUNTIME),
    findLocalImageWithExecutable: async (image: string) => image,
    ...overrides,
  } as ContainerProvider;
}

// Exercise real Bun lock generation against an in-memory registry without
// downloading packages, starting containers or calling any model provider.
async function fixture(run: (options: Parameters<typeof buildLatestHarnessImage>[2]) => Promise<void>, invalid?: string) {
  const registry = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const name = decodeURIComponent(url.pathname.slice(1));
      const dist = { tarball: url.origin + "/" + name + "/-/fixture.tgz", integrity: "sha512-" + sha512 };
      const pkg = { name, version, dist };
      return Response.json({ name, "dist-tags": { latest: version }, versions: { [version]: pkg } });
    },
  });
  const origin = registry.url.origin;
  try {
    await run({
      registries: [origin],
      fetcher: async input => {
        const url = String(input);
        if (url.startsWith(origin + "/")) return Response.json({
          name: url.slice(origin.length + 1, -"/latest".length), version: invalid === "version" ? version + "-rc.1" : version,
          dist: { integrity: "sha512-" + (invalid === "integrity" ? Buffer.alloc(64).toString("base64") : sha512) },
        });
        if (url.startsWith("https://api.github.com/")) return Response.json({
          tag_name: version, draft: false, prerelease: false,
          assets: ["x64", "arm64"].map(arch => ({ name: "agy_cli_linux_" + arch + ".tar.gz",
            digest: invalid === arch ? undefined : "sha256:" + sha256 })),
        });
        if (url === "https://zcode.z.ai/en") return new Response('<a href="https://cdn-zcode.z.ai/zcode/electron/releases/' + version + '/linux-x64/ZCode.deb">');
        if (url.startsWith("https://cdn-zcode.z.ai/")) {
          const arch = url.includes("linux-x64") ? "x64" : "arm64";
          return new Response("version: " + version + "\nfiles:\n  - url: ZCode-" + version + "-linux-" + arch
            + ".pkg.tar.zst\n    sha512: " + (invalid === arch ? "broken" : sha512));
        }
        return Response.json({ country: "US" });
      },
    });
  } finally { registry.stop(true); }
}

test("stages stable CLI and ACP packages in an isolated upgrade context", { timeout: 45_000 }, async () => {
  const lock = join(releaseDirectory, "codex", "bun.lock");
  const before = readFileSync(lock, "utf8");
  const probes: string[] = [];
  const contexts: string[] = [];
  const tags = new Set<string>();
  await fixture(async options => {
    for (const runtime of ["codex", "pi", "deepseek-harness", "claude-code", "qwen-code", "kimi-code"]) {
      const dependencies = read(join(releaseDirectory, runtime, "package.json")).dependencies;
      const expected = Object.fromEntries(Object.keys(dependencies).map(name => [name, version]));
      const result = await buildLatestHarnessImage(provider({
        buildImage: async (context, tag, args, file) => {
          contexts.push(context);
          tags.add(tag);
          expect(tag).toStartWith("localhost/mao-managed/foreman-" + runtime + ":upgrade-");
          expect(file).toBe(join(context, "mao-foreman.Containerfile"));
          expect(args?.BASE_IMAGE).toMatch(/@sha256:[a-f0-9]{64}$/);
          const staged = join(context, "harness", runtime);
          expect(readdirSync(staged).sort()).toEqual(["bun.lock", "package.json"]);
          expect(read(join(staged, "package.json")).dependencies).toEqual(expected);
          expect(readFileSync(join(staged, "bun.lock"), "utf8")).toContain("sha512-" + sha512);
          return pin(runtime);
        },
        findLocalImageWithExecutable: async (image, entry, check) => {
          expect(check).toEqual({ managedBun: true });
          probes.push(entry);
          return image;
        },
      }), runtime, options);
      expect(result).toEqual({ image: pin(runtime), versions: expected });
    }
  });
  expect(tags.size).toBe(6);
  expect(contexts.some(path => existsSync(path))).toBe(false);
  expect(probes).toEqual(["codex-acp", "codex", "openma-pi-acp", "pi", "dsh-acp", "dsh", "claude-agent-acp", "claude", "qwen", "kimi"]);
  expect(readFileSync(lock, "utf8")).toBe(before);
});

test("checks native Linux release archives for both container architectures", { timeout: 20_000 }, async () => {
  for (const runtime of ["zcode", "antigravity-cli"]) {
    await fixture(async options => {
      const result = await buildLatestHarnessImage(provider({
        buildImage: async context => {
          const staged = join(context, "harness", runtime);
          if (runtime === "zcode") {
            expect(read(join(staged, "package.json")).zcodeRelease).toEqual({ version, sha512: { x64: sha512, arm64: sha512 } });
          } else {
            const binaries = read(join(staged, "binaries.json"));
            for (const arch of ["x64", "arm64"]) {
              expect(binaries["linux-" + arch].sha256).toBe(sha256);
              expect(binaries["linux-" + arch].url).toEndWith("/" + version + "/agy_cli_linux_" + arch + ".tar.gz");
            }
          }
          return pin(runtime);
        },
      }), runtime, options);
      expect(result.versions[runtime]).toBe(version);
    });
    await fixture(async options => {
      await expect(buildLatestHarnessImage(provider(), runtime, options)).rejects.toThrow("arm64");
    }, "arm64");
  }
});

test("the ZCode upgrade launcher verifies archives before extracting the CLI and provider catalog", { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-zcode-test-"));
  try {
    const { Archive } = Bun as typeof Bun & { Archive: new (entries: Record<string, string>) => { bytes(): Promise<Uint8Array> } };
    const data = await new Archive({
      "usr/lib/zcode/glm/zcode.cjs": "// fixture",
      "usr/lib/zcode/config/provider/zcode-builtin.json": "{}",
      "usr/lib/zcode/unrelated": "unused",
    }).bytes();
    const digest = createHash("sha512").update(data).digest("base64");
    writeFileSync(join(directory, "release.tar"), data);
    writeFileSync(join(directory, "local.mjs"), 'globalThis.fetch = async () => new Response(Bun.file("release.tar"));', "utf8");
    for (const checksum of [sha512, digest]) {
      const zcodeRelease = { version, sha512: { arm64: checksum, x64: checksum } };
      writeFileSync(join(directory, "package.json"), JSON.stringify({ zcodeRelease }), "utf8");
      const launcher = Bun.spawn([process.execPath, "--no-env-file", "--preload", "./local.mjs",
        join(releaseDirectory, "container-launchers.mjs"), "zcode"], { cwd: directory, stdout: "ignore", stderr: "ignore" });
      expect(await launcher.exited).toBe(checksum === digest ? 0 : 1);
      expect(existsSync(join(directory, "glm", "zcode.cjs"))).toBe(checksum === digest);
      expect(existsSync(join(directory, "config", "provider", "zcode-builtin.json"))).toBe(checksum === digest);
      expect(existsSync(join(directory, "unrelated"))).toBe(false);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("rejects unstable or inconsistent package metadata before building", { timeout: 20_000 }, async () => {
  let builds = 0;
  const engine = provider({ buildImage: async () => { builds++; return pin("codex"); } });
  for (const invalid of ["version", "integrity"]) {
    await fixture(async options => {
      await expect(buildLatestHarnessImage(engine, "codex", options)).rejects.toThrow(invalid === "version" ? "稳定版本" : "临时依赖锁");
    }, invalid);
  }
  await expect(buildLatestHarnessImage(engine, "../codex")).rejects.toThrow("未知 Harness");
  expect(builds).toBe(0);
});

test("rejects unverified upgrade digests and cleans temporary contexts", async () => {
  const contexts: string[] = [];
  await fixture(async options => {
    for (const image of ["unavailable", "localhost/mao-managed/foreman-antigravity-cli:latest", pin("codex"), pin("antigravity-cli")]) {
      const engine = provider({
        buildImage: async context => {
          contexts.push(context);
          if (image === "unavailable") throw new Error("build failed");
          return image;
        },
        findLocalImageWithExecutable: async () => image.replace(sha256, "d".repeat(64)),
      });
      await expect(buildLatestHarnessImage(engine, "antigravity-cli", options)).rejects.toThrow(
        image === "unavailable" ? "build failed" : image === pin("antigravity-cli") ? "入口校验" : "固定摘要",
      );
    }
  });
  expect(contexts.some(path => existsSync(path))).toBe(false);
});
