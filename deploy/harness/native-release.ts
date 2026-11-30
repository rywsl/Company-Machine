import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import antigravity from "./antigravity-cli/binaries.json";

type Archive = { url: string; digest: string; algorithm: "sha256" | "sha512" };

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

export async function installNativeRelease(runtime: string, root: string) {
  if (runtime === "antigravity-cli") {
    const target = (antigravity as Record<string, { url: string; sha256: string }>)[process.platform + "-" + process.arch];
    if (!target) throw new Error("当前系统架构没有对应的 Antigravity 发行包");
    const archive = new Bun.Archive(await download({ url: target.url, digest: target.sha256, algorithm: "sha256" }));
    const bin = process.platform === "win32" ? "agy.exe" : "agy";
    for (const [name, file] of await archive.files()) {
      if (![bin, process.platform === "win32" ? "antigravity.exe" : "antigravity"].includes(basename(name))) continue;
      await Bun.write(join(root, bin), file);
      chmodSync(join(root, bin), 0o755);
      return;
    }
    throw new Error("Antigravity 发行包缺少启动文件");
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
    const files = await new Bun.Archive(Bun.zstdDecompressSync(bytes)).files();
    let entry = false;
    for (const [name, file] of files) {
      const suffix = name.match(/(?:^|\/)resources\/(glm\/.+|config\/provider\/.+)$/)?.[1] ?? name.match(/(?:^|\/)usr\/lib\/zcode\/(glm\/.+|config\/provider\/.+)$/)?.[1];
      if (!suffix || suffix.includes("..") || suffix.includes("\\")) continue;
      const path = join(root, suffix);
      mkdirSync(dirname(path), { recursive: true });
      await Bun.write(path, file);
      if (suffix === "glm/zcode.cjs") entry = true;
    }
    if (!entry) throw new Error("ZCode 发行包缺少启动文件");
  }
}

if (import.meta.main) await installNativeRelease(process.argv[2], process.argv[3]);
