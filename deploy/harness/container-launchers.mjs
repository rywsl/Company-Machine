import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { deepSeekRuntimeModules, installArchiveFiles, installNativeRelease } from "./native-release.ts";

const runtime = process.argv[2];
const root = process.cwd();
const modules = join(root, "node_modules");
const bin = join(root, "bin");
const bun = process.execPath;
const runtimeFlags = ["--no-env-file", "--no-install", "--config=/dev/null"];
const manifest = path => JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

// npm packages ship Node shebangs. Install separate entry points so Bun owns
// the process and signals, including for CLI fallback. Leave vendor files intact.
async function launcher(name, entry, env = {}, flags = []) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid Harness executable");
  // Adapters may invoke process.execPath again in the project directory.
  const options = { BUN_OPTIONS: runtimeFlags.join(" "), ...env };
  const assignments = Object.entries(options).map(([key, value]) => "export " + key + "=" + quote(value));
  const argv = [bun, ...runtimeFlags, ...flags, realpathSync(entry)].map(quote).join(" ");
  const file = join(bin, name);
  await Bun.write(file, ["#!/bin/sh", ...assignments, 'exec ' + argv + ' "$@"', ""].join("\n"));
  chmodSync(file, 0o755);
}

async function deepSeek(entry) {
  const cache = join(root, "dsh-cache");
  const path = deepSeekRuntimeModules(entry, cache);
  if (!path) throw new Error("Missing DeepSeek runtime manifest");
  const flags = ["--preload", join(import.meta.dir, "deepseek-bun.mjs")];
  const env = { DSH_ACP_CACHE_DIR: cache, NODE_PATH: path };
  // The runtime cannot be downloaded into a read-only Operator container.
  const registries = new Set([process.env.HARNESS_NPM_REGISTRY, "https://registry.npmmirror.com", "https://registry.npmjs.org"]);
  for (const registry of registries) {
    if (!registry) continue;
    const child = Bun.spawn([bun, ...runtimeFlags, ...flags, entry, "--prefetch-runtime"], {
      env: { ...process.env, ...env, DSH_ACP_REGISTRY: registry }, stdout: "inherit", stderr: "inherit",
    });
    if (await child.exited === 0) {
      // The vendor unpacks via mkdtemp (0700). Operators run without root.
      chmodSync(dirname(path), 0o755);
      await launcher("dsh", join(path, "@deepseek-ai/dsh/lib/bin.js"), env, flags);
      return launcher("dsh-acp", entry, env, flags);
    }
  }
  throw new Error("DeepSeek runtime prefetch failed");
}

// An explicit image upgrade carries its own Linux release. The host installer
// and its cache key stay pinned to the release shipped with the platform.
async function installZCode({ version, sha512 }) {
  const arch = process.arch;
  if (!["x64", "arm64"].includes(arch)) throw new Error("Unsupported ZCode architecture");
  const path = `/zcode/electron/releases/${version}/linux-${arch}/ZCode-${version}-linux-${arch}.pkg.tar.zst`;
  for (const host of ["https://cdn-zcode.z.ai", "https://cdn.codegeex.cn"]) {
    const response = await fetch(host + path, { signal: AbortSignal.timeout(600_000) }).catch(() => undefined);
    if (!response?.ok) continue;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (new Bun.CryptoHasher("sha512").update(bytes).digest("base64") !== sha512[arch]) continue;
    const files = await installArchiveFiles(bytes, root, name => {
      const suffix = name.match(/(?:^|\/)(?:resources|usr\/lib\/zcode)\/(glm\/.+|config\/provider\/.+)$/)?.[1];
      return suffix && !suffix.includes("..") && !suffix.includes("\\") ? suffix : undefined;
    });
    if (!files.has("glm/zcode.cjs")) throw new Error("ZCode release missing launcher");
    return;
  }
  throw new Error("ZCode release download or verification failed");
}

const zcode = runtime === "zcode" && manifest(root).zcodeRelease;
if (zcode) await installZCode(zcode);
else await installNativeRelease(runtime, root);
mkdirSync(bin, { recursive: true });
if (runtime === "claude-code") {
  const suffix = process.report.getReport().header.glibcVersionRuntime ? "" : "-musl";
  const native = join(modules, "@anthropic-ai/claude-agent-sdk-linux-" + process.arch + suffix, "claude");
  symlinkSync(realpathSync(native), join(bin, "claude"));
}
const env = {};
if (runtime === "zcode") {
  env.ZCODE_BIN = join(root, "glm/zcode.cjs");
  env.ZCODE_NODE = bun;
  env.ZCODE_KEEP_HAPPY_EYEBALLS = "1";
  env.BUN_OPTIONS = [...runtimeFlags, "--preload=" + join(import.meta.dir, "zcode-bun.mjs")].join(" ");
  await launcher("zcode", env.ZCODE_BIN, env);
}
if (runtime === "pi") env.PI_ACP_PI_PACKAGE_DIR = join(modules, "@earendil-works/pi-coding-agent");
for (const name of Object.keys(manifest(root).dependencies ?? {})) {
  const directory = join(modules, name);
  const commands = manifest(directory).bin;
  const entries = typeof commands === "string" ? { [name.split("/").pop()]: commands } : commands;
  for (const [command, entry] of Object.entries(entries ?? {})) {
    if (command === "dsh-acp") await deepSeek(join(directory, entry));
    else await launcher(command, join(directory, entry), env);
  }
}
