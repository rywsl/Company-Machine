import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mirrorImageReference, resolveDockerHubImage, type DockerHubMirrorFetcher } from "../runtime/dockerhub-mirror";
import type { ContainerProvider } from "../runtime/podman";
import { officialHarness } from "./harness";
import { packageSources, releaseDirectory } from "./harness-adapters";
import { randomUuid } from "./legacy/foundation";

const linuxArchitectures = ["x64", "arm64"] as const;
const sha512 = /^[a-zA-Z0-9+/]{86}==$/;
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const installerFiles = ["container-launchers.mjs", "native-release.ts", "deepseek-bun.mjs", "deepseek-ptc.mjs", "deepseek-ptc-types.mjs", "zcode-bun.mjs"];

function stableVersion(value: unknown, name: string): string {
  if (typeof value !== "string" || !versionPattern.test(value)) throw new Error(name + " 未返回有效的稳定版本");
  return value;
}

async function metadata(fetcher: DockerHubMirrorFetcher, url: string) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error("无法获取 Harness 发行信息 (HTTP " + response.status + ")");
  return response;
}

async function antigravityRelease(fetcher: DockerHubMirrorFetcher) {
  const repository = "google-antigravity/antigravity-cli";
  const release = await (await metadata(fetcher, "https://api.github.com/repos/" + repository + "/releases/latest")).json() as {
    tag_name: string; prerelease: boolean; draft: boolean; assets: { name: string; digest?: string }[];
  };
  const version = stableVersion(release.tag_name, "Antigravity");
  if (release.prerelease !== false || release.draft !== false) throw new Error("Antigravity 尚未发布此稳定版本");
  const binaries = Object.fromEntries(linuxArchitectures.map(arch => {
    const file = "agy_cli_linux_" + arch + ".tar.gz";
    const digest = release.assets.find(asset => asset.name === file)?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
    if (!digest) throw new Error("Antigravity 缺少 Linux " + arch + " 发行包校验值");
    return ["linux-" + arch, { url: "https://github.com/" + repository + "/releases/download/" + version + "/" + file, sha256: digest }];
  }));
  return { version, binaries };
}

async function zcodeRelease(fetcher: DockerHubMirrorFetcher) {
  // The public download links identify the current release. Its per-architecture
  // updater manifests include the archive used by the Bun launcher.
  const page = await (await metadata(fetcher, "https://zcode.z.ai/en")).text();
  const version = stableVersion(page.match(/href="https:\/\/cdn-zcode\.z\.ai\/zcode\/electron\/releases\/([\d.]+)\/linux-(?:x64|arm64)\//)?.[1], "ZCode");
  const checksums = await Promise.all(linuxArchitectures.map(async arch => {
    const origin = "https://cdn-zcode.z.ai/zcode/electron/releases/" + version + "/linux-" + arch;
    const yaml = await (await metadata(fetcher, origin + "/latest.yml")).text();
    const manifest = Bun.YAML.parse(yaml) as { version: string; files: { url: string; sha512: string }[] };
    const name = "ZCode-" + version + "-linux-" + arch + ".pkg.tar.zst";
    const digest = manifest.files.find(file => file.url === name)?.sha512;
    if (manifest.version !== version || !digest || !sha512.test(digest)) throw new Error("ZCode 缺少 Linux " + arch + " 发行包校验值");
    return [arch, digest];
  }));
  return { version, sha512: Object.fromEntries(checksums) };
}

async function npmRelease(fetcher: DockerHubMirrorFetcher, registry: string, name: string) {
  const info = await (await metadata(fetcher, registry + "/" + name + "/latest")).json() as {
    name: string; version: string; dist?: { integrity?: string };
  };
  const integrity = info.dist?.integrity;
  if (info.name !== name || !integrity?.startsWith("sha512-") || !sha512.test(integrity.slice(7))) {
    throw new Error(name + " 发行包名称或校验值无效");
  }
  return { name, version: stableVersion(info.version, name), integrity };
}

// Generate the lock outside both the checkout and the image context. Never
// forward a developer's npm config, model credentials or lifecycle scripts.
async function lockPackages(directory: string, registry: string, packages: Awaited<ReturnType<typeof npmRelease>>[]) {
  const child = Bun.spawn([process.execPath, "--no-env-file", "install", "--lockfile-only", "--ignore-scripts",
    "--save-text-lockfile", "--registry", registry], {
    cwd: directory, stdout: "ignore", stderr: "ignore", timeout: 180_000,
    env: { HOME: directory, USERPROFILE: directory, SystemRoot: process.env.SystemRoot,
      BUN_INSTALL_CACHE_DIR: join(directory, "cache"), PATH: process.env.PATH },
  });
  if (await child.exited !== 0) throw new Error("生成 Harness 临时依赖锁失败");
  type Lock = { packages: Record<string, [string, string, object, string]> };
  const { JSONC } = Bun as typeof Bun & { JSONC: { parse(text: string): Lock } };
  const lock = JSONC.parse(readFileSync(join(directory, "bun.lock"), "utf8"));
  for (const { name, version, integrity } of packages) {
    const entry = lock.packages[name];
    if (entry?.[0] !== name + "@" + version || entry[3] !== integrity) throw new Error(name + " 版本或校验值与临时依赖锁不一致");
  }
}

async function stagePackages(root: string, target: string, runtime: string, registries: string[], fetcher: DockerHubMirrorFetcher) {
  const source = join(releaseDirectory, runtime);
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  const binaries = join(target, "..", "antigravity-cli", "binaries.json");
  if (runtime === "antigravity-cli") {
    const release = await antigravityRelease(fetcher);
    writeFileSync(binaries, JSON.stringify(release.binaries), "utf8");
    for (const file of ["package.json", "bun.lock"]) copyFileSync(join(source, file), join(target, file));
    return { versions: { [runtime]: release.version }, registry: "" };
  }
  copyFileSync(join(releaseDirectory, "antigravity-cli", "binaries.json"), binaries);
  if (runtime === "zcode") manifest.zcodeRelease = await zcodeRelease(fetcher);
  let lastError: unknown;
  for (const registry of registries) {
    try {
      const url = new URL(registry);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("无效的 Harness 包源");
      const packages = await Promise.all(Object.keys(manifest.dependencies).map(name => npmRelease(fetcher, registry, name)));
      manifest.dependencies = Object.fromEntries(packages.map(pkg => [pkg.name, pkg.version]));
      const directory = mkdtempSync(join(root, "resolve-"));
      writeFileSync(join(directory, "package.json"), JSON.stringify(manifest), "utf8");
      await lockPackages(directory, registry, packages);
      for (const file of ["package.json", "bun.lock"]) copyFileSync(join(directory, file), join(target, file));
      const versions: Record<string, string> = { ...manifest.dependencies };
      if (manifest.zcodeRelease) versions.zcode = manifest.zcodeRelease.version;
      return { versions, registry };
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error("未配置 Harness 包源");
}

export async function buildLatestHarnessImage(provider: ContainerProvider, runtime: string,
  options: { fetcher?: DockerHubMirrorFetcher; registries?: string[] } = {},
): Promise<{ image: string; versions: Record<string, string> }> {
  const definition = officialHarness(runtime);
  if (!definition) throw new Error("无法升级未知 Harness");
  if (!provider.buildImage || !provider.findLocalImageWithExecutable) throw new Error("当前运行时无法构建或校验 Harness 镜像");
  const root = mkdtempSync(join(tmpdir(), "mao-harness-upgrade-"));
  try {
    const context = join(root, "deploy");
    const target = join(context, "harness", runtime);
    mkdirSync(target, { recursive: true });
    mkdirSync(join(context, "harness", "antigravity-cli"), { recursive: true });
    for (const file of installerFiles) copyFileSync(join(releaseDirectory, file), join(context, "harness", file));
    const containerfile = join(context, "mao-foreman.Containerfile");
    copyFileSync(join(releaseDirectory, "..", "mao-foreman.Containerfile"), containerfile);
    const { versions, registry } = await stagePackages(root, target, runtime, options.registries ?? packageSources(), options.fetcher ?? fetch);
    const base = readFileSync(containerfile, "utf8").match(/^ARG BASE_IMAGE=(docker\.io\/oven\/bun@sha256:[a-f0-9]{64})\s*$/m)?.[1];
    if (!base) throw new Error("Harness 基础镜像缺少固定摘要");
    const preferred = await resolveDockerHubImage(base, { fetcher: options.fetcher });
    const repository = "localhost/mao-managed/foreman-" + runtime;
    const tag = repository + ":upgrade-" + randomUuid();
    const executable = definition.acpExecutable ?? definition.executable;
    let image: string | undefined;
    let failure: unknown;
    for (const candidate of new Set([preferred, base, mirrorImageReference(base, "docker.1panel.live")!])) {
      try {
        image = await provider.buildImage(context, tag, {
          BASE_IMAGE: candidate, HARNESS_RUNTIME: runtime, HARNESS_EXECUTABLE: executable, HARNESS_NPM_REGISTRY: registry,
        }, containerfile);
        break;
      } catch (error) { failure = error; }
    }
    if (!image) throw failure ?? new Error("Harness 构建未返回镜像");
    const [name, digest] = image.split("@");
    if ((name !== repository && name !== tag) || !/^sha256:[0-9a-f]{64}$/.test(digest) || image !== name + "@" + digest) {
      throw new Error("Harness 构建未返回候选镜像的固定摘要");
    }
    const cli = runtime === "deepseek-harness" ? "dsh" : definition.executable;
    for (const entry of new Set([executable, cli])) {
      const verified = await provider.findLocalImageWithExecutable(image, entry, { managedBun: true });
      if (verified !== image) throw new Error("候选 Harness 镜像未通过入口校验 " + entry);
    }
    return { image, versions };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
