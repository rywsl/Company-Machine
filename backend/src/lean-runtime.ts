import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FactoryError } from "./legacy/errors";
import { randomUuid } from "./legacy/foundation";

/** The optional proof toolchain is intentionally versioned independently from Bun. */
export const elanVersion = "4.5.0";
// Pinned compatibility baseline for the checked-in MRL proofs. MAO can move
// this only with a new manifest and proof compatibility review.
export const leanVersion = "4.19.0";
export const leanToolchain = `leanprover/lean4:v${leanVersion}`;

type Asset = { url: string; sha256: string; archive: "zip" | "tar.gz"; executable: string };

const assets: Record<string, Asset> = {
  "win32-x64": {
    url: `https://github.com/leanprover/elan/releases/download/v${elanVersion}/elan-x86_64-pc-windows-msvc.zip`,
    sha256: "299606d5465efeb44be5601366c4867e668ca0bad96cf3d4e25654f8e271853c",
    archive: "zip", executable: "elan-init.exe",
  },
  "linux-x64": {
    url: `https://github.com/leanprover/elan/releases/download/v${elanVersion}/elan-x86_64-unknown-linux-gnu.tar.gz`,
    sha256: "797beeb1244d07a6887942f85b32b5c03339c5a69adbb24ffa6ca747eb6bd5e4",
    archive: "tar.gz", executable: "elan-init",
  },
  "darwin-arm64": {
    url: `https://github.com/leanprover/elan/releases/download/v${elanVersion}/elan-aarch64-apple-darwin.tar.gz`,
    sha256: "168e74a381e01c4d6d322f04dc72ab08fec416cbfb3aaa7805f209231f61acf6",
    archive: "tar.gz", executable: "elan-init",
  },
  "darwin-x64": {
    url: `https://github.com/leanprover/elan/releases/download/v${elanVersion}/elan-x86_64-apple-darwin.tar.gz`,
    sha256: "bc2d0b6e303237480fe03080469f758748775a3f84d84c979e6ecce0517f425e",
    archive: "tar.gz", executable: "elan-init",
  },
  "linux-arm64": {
    url: `https://github.com/leanprover/elan/releases/download/v${elanVersion}/elan-aarch64-unknown-linux-gnu.tar.gz`,
    sha256: "bcbd317af7c5b6a14c55cbaa601045f4bd2513ec36ae38cc0764bd894e270695",
    archive: "tar.gz", executable: "elan-init",
  },
};

export type LeanRuntimeState = "disabled" | "available" | "blocked";
export type LeanRuntimeStatus = {
  state: LeanRuntimeState;
  root: string;
  platform: string;
  elan?: string;
  lean?: string;
  reason?: string;
};

function key(platform = process.platform, arch = process.arch) { return `${platform}-${arch}`; }
function executable(root: string) { return join(root, "elan-home", "bin", process.platform === "win32" ? "elan.exe" : "elan"); }
function checkedDigest(bytes: Uint8Array) { return createHash("sha256").update(bytes).digest("hex"); }
function fail(message: string): never { throw new FactoryError("LEAN_RUNTIME_INVALID", message); }

async function exists(path: string) { try { await stat(path); return true; } catch { return false; } }

export function leanRuntimeAsset(platform = process.platform, arch = process.arch): Asset | undefined {
  return assets[key(platform, arch)];
}

export function leanRuntimePlan(root: string, platform = process.platform, arch = process.arch) {
  const asset = leanRuntimeAsset(platform, arch);
  return asset ? {
    root, platform, arch, elanVersion, leanVersion, toolchain: leanToolchain,
    archive: asset.url, archiveSha256: `sha256:${asset.sha256}`,
    executable: join(root, "elan-home", "bin", platform === "win32" ? "elan.exe" : "elan"),
  } : undefined;
}

export async function leanRuntimeStatus(root: string, platform = process.platform, arch = process.arch): Promise<LeanRuntimeStatus> {
  const resolvedRoot = resolve(root);
  const metaPath = join(resolvedRoot, "manifest.json");
  const expectedElan = executable(resolvedRoot);
  const legacyElan = join(resolvedRoot, platform === "win32" ? "elan.exe" : "elan");
  if (!(await exists(metaPath))) {
    if (!(await exists(expectedElan)) && !(await exists(legacyElan))) return { state: "disabled", root, platform: `${platform}/${arch}` };
    return { state: "blocked", root: resolvedRoot, platform: `${platform}/${arch}`, elan: (await exists(expectedElan)) ? expectedElan : legacyElan, reason: "Lean 工具链缺少可验证清单" };
  }
  try {
    const meta = JSON.parse(await readFile(metaPath, "utf8")) as { elanVersion?: string; leanVersion?: string; elan?: string; lean?: string };
    const elan = typeof meta.elan === "string" ? meta.elan : executable(resolvedRoot);
    if (meta.elanVersion !== elanVersion || meta.leanVersion !== leanVersion || !(await exists(elan))
      || !meta.lean || !(await exists(meta.lean))) {
      return { state: "blocked", root: resolvedRoot, platform: `${platform}/${arch}`, elan, reason: "Lean 工具链版本与固定版本不一致" };
    }
    return { state: "available", root: resolvedRoot, platform: `${platform}/${arch}`, elan, lean: meta.lean };
  } catch {
    return { state: "blocked", root: resolvedRoot, platform: `${platform}/${arch}`, elan: executable(resolvedRoot), reason: "Lean 工具链缺少可验证清单" };
  }
}

export type LeanRuntimeEnableOptions = {
  root: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  /** Test seam and host-specific process runner. Production uses Bun.spawn. */
  run?: (argv: string[], options: Record<string, unknown>) => Promise<{ exitCode: number; stdout?: Uint8Array; stderr?: Uint8Array }>;
};

async function runCommand(argv: string[], options: Record<string, unknown>) {
  const child = Bun.spawn(argv, options as any);
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    child.stdout ? new Response(child.stdout).arrayBuffer() : Promise.resolve(new ArrayBuffer(0)),
    child.stderr ? new Response(child.stderr).arrayBuffer() : Promise.resolve(new ArrayBuffer(0)),
  ]);
  return { exitCode, stdout: new Uint8Array(stdout), stderr: new Uint8Array(stderr) };
}

async function extract(archive: string, destination: string, format: Asset["archive"], signal?: AbortSignal) {
  const command = format === "zip" ? ["tar", "-xf", archive, "-C", destination] : ["tar", "-xzf", archive, "-C", destination];
  const child = Bun.spawn(command, { cwd: destination, stdin: "ignore", stdout: "ignore", stderr: "pipe", signal,
    ...(process.platform === "win32" ? { windowsHide: true } : {}) } as any);
  const stderr = child.stderr ? await new Response(child.stderr).text() : "";
  const code = await child.exited;
  if (code !== 0) fail(`无法解包 Lean 工具链发行包${stderr.trim() ? `: ${stderr.trim().slice(0, 240)}` : ""}`);
}

export async function enableLeanRuntime(options: LeanRuntimeEnableOptions): Promise<LeanRuntimeStatus> {
  const root = resolve(options.root);
  const asset = leanRuntimeAsset();
  if (!asset) return { state: "blocked", root, platform: `${process.platform}/${process.arch}`, reason: "当前平台没有固定的 Lean 工具链资产" };
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const fetcher = options.fetcher ?? fetch;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const response = await fetcher(asset.url, { redirect: "follow", signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
  const finalHost = new URL(response.url || asset.url).hostname.toLowerCase();
  if (!["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"].includes(finalHost)) {
    fail("Lean 工具链下载重定向到了未授权域名");
  }
  if (!response.ok || !response.body) fail("Lean 工具链下载失败");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (checkedDigest(bytes) !== asset.sha256) fail("Lean 工具链摘要校验失败");
  const staging = join(root, `.staging-${randomUuid()}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const archive = join(staging, asset.archive === "zip" ? "elan.zip" : "elan.tar.gz");
    await writeFile(archive, bytes, { mode: 0o600 });
    await extract(archive, staging, asset.archive, signal);
    const run = options.run ?? runCommand;
    const home = join(root, "elan-home");
    await mkdir(home, { recursive: true, mode: 0o700 });
    const elanEnv = { ...process.env, ELAN_HOME: home };
    const source = join(staging, asset.executable);
    if (!(await exists(source))) fail("Lean 工具链发行包缺少 elan-init 安装器");
    const installer = await run([source, "-y", "--no-modify-path", "--default-toolchain", "none"], {
      env: elanEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore",
      ...(process.platform === "win32" ? { windowsHide: true } : {}),
    });
    if (installer.exitCode !== 0) fail("elan 安装器执行失败");
    const target = join(home, "bin", process.platform === "win32" ? "elan.exe" : "elan");
    if (!(await exists(target))) fail("elan 安装器没有生成可执行文件");
    if (process.platform !== "win32") await chmod(target, 0o700);
    const version = await run([target, "--version"], { env: elanEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(process.platform === "win32" ? { windowsHide: true } : {}) });
    if (version.exitCode !== 0 || !new TextDecoder().decode(version.stdout).includes(elanVersion)) fail("elan 自检失败");
    const install = await run([target, "toolchain", "install", leanToolchain], { env: elanEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(process.platform === "win32" ? { windowsHide: true } : {}) });
    if (install.exitCode !== 0) fail("Lean 工具链安装失败");
    const selected = await run([target, "default", leanToolchain], { env: elanEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(process.platform === "win32" ? { windowsHide: true } : {}) });
    if (selected.exitCode !== 0) fail("Lean 工具链默认选择失败");
    const located = await run([target, "which", "lean"], { env: elanEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(process.platform === "win32" ? { windowsHide: true } : {}) });
    if (located.exitCode !== 0) fail("Lean 工具链缺少 lean 可执行文件");
    const lean = new TextDecoder().decode(located.stdout).trim();
    if (!lean || !(await exists(lean))) fail("Lean 工具链路径无效");
    const manifest = { schema: "mao.lean-runtime/1", elanVersion, leanVersion, toolchain: leanToolchain, platform: process.platform, arch: process.arch, archive: asset.url, archiveSha256: `sha256:${asset.sha256}`, elan: target, lean };
    await writeFile(join(root, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    return { state: "available", root, platform: `${process.platform}/${process.arch}`, elan: target, lean };
  } finally { await rm(staging, { recursive: true, force: true }); }
}
