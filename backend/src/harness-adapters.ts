import { installNativeRelease } from "../../deploy/harness/native-release";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { HarnessDefinition } from "./harness";
import { hostHarness } from "./harness-local";
import { getActivePlatformSettings } from "./platform-settings";

export const releaseDirectory = resolve(import.meta.dir, "../../deploy/harness");
export const internationalRegistry = "https://registry.npmjs.org";
export const domesticRegistry = "https://registry.npmmirror.com";

export function packageSources(preferred = getActivePlatformSettings().acp.npmRegistry) {
  return [...new Set([preferred || internationalRegistry, internationalRegistry, domesticRegistry])];
}

export async function fromPackageSource<T>(sources: string[], attempt: (source: string) => Promise<T>) {
  let last: unknown;
  for (const source of sources) {
    try { return await attempt(source); } catch (error) { last = error; }
  }
  throw new Error("Harness 下载失败，请检查网络后重试", { cause: last });
}

const pending = new Map<string, Promise<string>>();
export function bundledNode(root: string) {
  const platform = process.platform === "win32" ? "win" : process.platform;
  const name = platform === "darwin" && process.arch === "arm64" ? "node-bin-darwin-arm64" : `node-${platform}-${process.arch}`;
  return join(root, "node_modules", name, "bin", process.platform === "win32" ? "node.exe" : "node");
}

export function releaseEntry(root: string, definition: HarnessDefinition) {
  const modules = join(root, "node_modules");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const pkg of Object.keys(manifest.dependencies)) {
    const info = JSON.parse(readFileSync(join(modules, pkg, "package.json"), "utf8"));
    const entry = info.bin?.[definition.acpExecutable ?? definition.executable];
    if (entry) return join(modules, pkg, entry);
  }
  throw new Error(`${definition.displayName} 缺少启动入口`);
}

type Package = {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
type Lock = { workspaces: { "": Package }; packages: Record<string, [string, string, Package, string]> };

/** Keep the pinned adapter and its dependencies. The host provides its CLI, including optional native packages. */
export function adapterOnlyRelease(runtime: string, source: string) {
  const lock = (Bun as typeof Bun & { JSONC: { parse(text: string): Lock } }).JSONC.parse(source);
  const omitted = (name: string) => runtime === "codex" ? name === "@openai/codex"
    : runtime === "claude-code" ? name.startsWith("@anthropic-ai/claude-agent-sdk-")
    : runtime === "pi" && name === "@earendil-works/pi-coding-agent";
  const retained = new Set<string>();
  function visit(pkg: Package, parent: string) {
    for (const deps of [pkg.dependencies, pkg.optionalDependencies, pkg.peerDependencies]) {
      if (!deps) continue;
      for (const name of Object.keys(deps)) {
        if (omitted(name)) { delete deps[name]; continue; }
        const scoped = parent + "/" + name;
        const key = Object.hasOwn(lock.packages, scoped) ? scoped : name;
        if (!Object.hasOwn(lock.packages, key) || retained.has(key)) continue;
        retained.add(key);
        visit(lock.packages[key][2], key);
      }
    }
  }
  visit(lock.workspaces[""], "");
  for (const name of Object.keys(lock.packages)) if (!retained.has(name)) delete lock.packages[name];
  return { manifest: { ...lock.workspaces[""], private: true }, lock };
}

export async function ensureHarnessAdapter(definition: HarnessDefinition, root = process.env.FACTORY_ROOT ?? resolve(".factory"), host = hostHarness(definition)) {
  if (host.customAdapter && !host.adapter) throw new Error(definition.displayName + " 指定的 ACP 程序不存在");
  if (host.explicit && !host.cli) throw new Error(definition.displayName + " 指定的本机程序不存在");
  if (host.adapter) return;
  if (definition.id === "pi" && host.cli && !host.bindings.PI_ACP_PI_PACKAGE_DIR) throw new Error("找不到本机 Pi 的安装目录");
  const source = join(releaseDirectory, definition.id);
  const lock = readFileSync(join(source, "bun.lock"));
  const digest = createHash("sha256").update(lock).update(readFileSync(join(releaseDirectory, "native-release.ts"))).update(readFileSync(join(releaseDirectory, "antigravity-cli/binaries.json"))).digest("hex");
  const full = resolve(root, "harness", "releases", definition.id, process.platform + "-" + process.arch, digest);
  if (existsSync(join(full, "ready"))) return full;
  const bridgeOnly = Object.keys(host.bindings).length > 0;
  const destination = bridgeOnly ? full + "-adapter" : full;
  const ready = () => existsSync(join(destination, "ready"));
  if (ready()) return destination;
  const existing = pending.get(destination);
  if (existing) return existing;
  const work = fromPackageSource(packageSources(), async registry => {
    const parent = resolve(destination, "..");
    mkdirSync(parent, { recursive: true });
    const staging = mkdtempSync(join(parent, "install-"));
    try {
      if (bridgeOnly) {
        const release = adapterOnlyRelease(definition.id, lock.toString("utf8"));
        await Bun.write(join(staging, "package.json"), JSON.stringify(release.manifest));
        await Bun.write(join(staging, "bun.lock"), JSON.stringify(release.lock));
      } else {
        for (const name of ["package.json", "bun.lock"]) copyFileSync(join(source, name), join(staging, name));
      }
      const child = Bun.spawn([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts", "--registry", registry], {
        cwd: staging, stdout: "ignore", stderr: "ignore", timeout: 180_000,
      });
      if (await child.exited !== 0 || !existsSync(bundledNode(staging))) throw new Error("受管运行包安装失败");
      if (definition.id !== "antigravity-cli" && !existsSync(releaseEntry(staging, definition))) throw new Error("受管启动入口缺失");
      if (!bridgeOnly) await installNativeRelease(definition.id, staging);
      await Bun.write(join(staging, "ready"), digest);
      try { renameSync(staging, destination); } catch (error) { if (!ready()) throw error; }
      return destination;
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }).finally(() => pending.delete(destination));
  pending.set(destination, work);
  return work;
}
