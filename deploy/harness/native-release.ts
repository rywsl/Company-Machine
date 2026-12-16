import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import antigravity from "./antigravity-cli/binaries.json";

type Archive = { url: string; digest: string; algorithm: "sha256" | "sha512" };

// dsh-acp 0.4.43 resolves a separately verified standalone runtime. Bun
// reads NODE_PATH before the adapter has had a chance to unpack that tree.
export function deepSeekRuntimeModules(entry: string, cache: string): string | undefined {
  const manifest = join(dirname(entry), "..", "vendor", "runtime.json");
  if (!lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return undefined;
  const { dsh, sha256 } = JSON.parse(readFileSync(manifest, "utf8"));
  if (typeof dsh !== "string" || !/^[0-9][0-9A-Za-z.+-]*$/.test(dsh)
    || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error("无效的 DeepSeek Harness 运行包清单");
  return join(cache, dsh + "-" + sha256.slice(0, 12), "node_modules");
}

async function download(release: Archive) {
  const urls = [release.url];
  if (release.url.startsWith("https://github.com/")) urls.push("https://ghfast.top/" + release.url);
  if (release.url.startsWith("https://cdn-zcode.z.ai/")) urls.push(release.url.replace("cdn-zcode.z.ai", "cdn.codegeex.cn"));
  for (const url of urls) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
      if (!response.ok) continue;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const hash = createHash(release.algorithm).update(bytes);
      if (hash.digest(release.algorithm === "sha256" ? "hex" : "base64") === release.digest) return bytes;
    } catch { /* Try the other release source. */ }
  }
  throw new Error("无法下载或校验 Harness 发行包");
}

async function tar(args: string[]) {
  const child = Bun.spawn(["tar", ...args], { stdout: "pipe", stderr: "ignore" });
  const [status, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (status !== 0) throw new Error("Harness 发行包解压失败");
  return stdout;
}

export async function installArchiveFiles(bytes: Uint8Array, root: string, select: (name: string) => string | undefined) {
  const installed = new Set<string>();
  const write = (target: string, save: (path: string) => unknown | Promise<unknown>) => {
    const path = join(root, target);
    mkdirSync(dirname(path), { recursive: true });
    return Promise.resolve(save(path)).then(() => { installed.add(target); });
  };
  const signature = Buffer.from(bytes.subarray(0, 6)).toString("hex");
  // Windows Antigravity ships ZIP. ZCode's x64 release is XZ despite its URL suffix.
  if (signature.startsWith("504b0304")) {
    // The Windows host uses MAO's streaming ZIP reader. Linux image builds only use tar releases.
    const { visitZipFiles } = await import("../../backend/src/business-archive-files");
    const staging = mkdtempSync(join(tmpdir(), "mao-harness-zip-"));
    try {
      const archive = join(staging, "release.zip");
      await Bun.write(archive, bytes);
      await visitZipFiles(archive, async ({ name, mode, extract }) => {
        if (name.endsWith("/") || (mode & 0xf000) !== 0 && (mode & 0xf000) !== 0x8000) return;
        const target = select(name);
        if (target) await write(target, extract);
      });
    } finally { rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  } else if (signature === "fd377a585a00") {
    const staging = mkdtempSync(join(tmpdir(), "mao-harness-archive-"));
    try {
      const archive = join(staging, "release.archive");
      const manifest = join(staging, "files.txt");
      const unpacked = join(staging, "unpacked");
      mkdirSync(unpacked);
      await Bun.write(archive, bytes);
      const names = (await tar(["-tf", archive])).split(/\r?\n/).flatMap((name) => {
        if (!name || name.trim() !== name || /^[-/]/.test(name) || name.endsWith("/") || /[:\\\r\t]/.test(name) || name.split("/").includes("..")) return [];
        const target = select(name);
        return target ? [{ name, target }] : [];
      });
      if (names.length) {
        await Bun.write(manifest, names.map(({ name }) => name).join("\n") + "\n");
        await tar(["-xf", archive, "-C", unpacked, "-T", manifest]);
        const unpackedRoot = realpathSync(unpacked);
        for (const { name, target } of names) {
          const source = join(unpackedRoot, name);
          if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) continue;
          const resolved = realpathSync(source);
          const within = relative(unpackedRoot, resolved);
          if (isAbsolute(within) || within.startsWith("..")) continue;
          await write(target, (path) => copyFileSync(resolved, path));
        }
      }
    } finally {
      rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  } else {
    const archive = new Bun.Archive(signature.startsWith("28b52ffd") ? Bun.zstdDecompressSync(bytes) : bytes);
    for (const [name, file] of await archive.files()) {
      const target = select(name);
      if (target) await write(target, (path) => Bun.write(path, file));
    }
  }
  return installed;
}

export async function installNativeRelease(runtime: string, root: string) {
  if (runtime === "antigravity-cli") {
    const target = (antigravity as Record<string, { url: string; sha256: string }>)[process.platform + "-" + process.arch];
    if (!target) throw new Error("当前系统架构没有对应的 Antigravity 发行包");
    const archive = await download({ url: target.url, digest: target.sha256, algorithm: "sha256" });
    const bin = process.platform === "win32" ? "agy.exe" : "agy";
    const alternatives = [bin, process.platform === "win32" ? "antigravity.exe" : "antigravity"];
    const installed = await installArchiveFiles(archive, root, (name) => alternatives.includes(basename(name)) ? bin : undefined);
    if (!installed.has(bin)) throw new Error("Antigravity 发行包缺少启动文件");
    chmodSync(join(root, bin), 0o755);
    return;
  }
  if (runtime === "zcode") {
    // The desktop archive contains the portable JS app-server and its provider catalog.
    const arm = process.arch === "arm64";
    const arch = arm ? "arm64" : "x64";
    const bytes = await download({
      url: "https://cdn-zcode.z.ai/zcode/electron/releases/4.0.0/linux-" + arch + "/ZCode-4.0.0-linux-" + arch + ".pkg.tar.zst",
      algorithm: "sha512",
      digest: arm ? "ErmV/pyqGySJxBKOjA5gGTe8KikNdxKS5WzlfvF0kjpQjnw1BQ879DU8dxGdwZxLksLVAKSmRllIhhJ0mnjpeQ==" : "2H0nBbCTHQU3w0UBRNslUmG7IAW3KXUN+ByV8FVqbyhx02W8XoA/QBGOQwUuc5bH1LJxRLJayLdxVs2YujDBWA==",
    });
    const installed = await installArchiveFiles(bytes, root, (name) => {
      const suffix = name.match(/(?:^|\/)resources\/(glm\/.+|config\/provider\/.+)$/)?.[1] ?? name.match(/(?:^|\/)usr\/lib\/zcode\/(glm\/.+|config\/provider\/.+)$/)?.[1];
      return suffix && !suffix.includes("..") && !suffix.includes("\\") ? suffix : undefined;
    });
    if (!installed.has("glm/zcode.cjs")) throw new Error("ZCode 发行包缺少启动文件");
  }
}

if (import.meta.main) await installNativeRelease(process.argv[2], process.argv[3]);
