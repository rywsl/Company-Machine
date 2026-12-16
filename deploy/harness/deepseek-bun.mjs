import * as module from "node:module";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "./deepseek-ptc-types.mjs";

// Bun resolves bare package names through NODE_PATH at process startup.
// The adapter must still select and verify its own runtime. Reject a
// different resolved tree instead of silently loading an unrelated copy.
function registerHooks({ resolve }) {
  const name = "@deepseek-ai/dsh/package.json";
  const expected = fileURLToPath(resolve(name).url);
  const actual = Bun.resolveSync(name, process.argv[1]);
  if (realpathSync(actual) !== realpathSync(expected)) throw new Error("DeepSeek Harness 运行包路径不匹配");
}

const flags = ["--no-env-file", "--no-install", process.platform === "win32" ? "--config=NUL" : "--config=/dev/null"];

// Only adapt the pinned provider's built entry points, in memory. Never edit
// the verified cache or continue with a partially recognized launch sequence.
function adapt(path, ...changes) {
  let contents = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  for (const [from, to] of changes) {
    if (!contents.includes(from) || contents.indexOf(from) !== contents.lastIndexOf(from)) {
      throw new Error("DeepSeek PTC 启动协议不兼容: " + path);
    }
    contents = contents.replace(from, () => to);
  }
  return { loader: "js", contents };
}

function bunPtcArgs(fs, config, executable, heapFlag, args) {
  if (config.launch.kind === "embedded") return args;
  if (config.launch.bootstrapPath !== undefined || executable !== process.execPath) return [heapFlag, ...args];
  const preload = fs.processPathFromHostPath(join(import.meta.dir, "deepseek-ptc.mjs"));
  if (!preload) throw new Error("DeepSeek PTC 子进程无法访问 Bun 入口");
  const [vmFlag, entry, bytes] = args;
  if (vmFlag !== "--experimental-vm-modules" || args.length !== 3) throw new Error("DeepSeek PTC 子进程参数不兼容");
  return [...flags, "--preload", preload, entry, bytes, String(config.maxOldGenerationSizeMb)];
}

Bun.plugin({
  name: "dsh-acp",
  setup(build) {
    // Replace V8 flags before sandbox.confine. The provider still owns the
    // process, policy, RPC, binding validation, cancellation and state lifetime.
    build.onLoad({ filter: /[\\/]@deepseek-ai[\\/]dsh-ptc-runtime-node[\\/]lib[\\/]index\.js$/ }, ({ path }) => {
      const bootstrap = "bootstrapArgs(this.ctx.fs, this.config.launch, this.config.maxMessageBytes)";
      const result = adapt(path,
        ["import { stripTypeScriptTypes }", "import { stripTypeScriptTypes, bunPtcArgs }"],
        ["...packaged ? [] : [heapFlag],\n\t\t\t..." + bootstrap,
          `...bunPtcArgs(this.ctx.fs, this.config, executable, heapFlag, ${bootstrap})`]);
      result.contents = result.contents
        .replaceAll("fresh Node process", "fresh Bun process")
        .replaceAll("Node APIs are available", "Bun and compatible Node APIs are available")
        .replaceAll("Node process exited", "PTC process exited");
      return result;
    });
    // Bun consumes the first standalone -- after a script. Retain the
    // private delimiter expected by the Windows Job and Linux scope runners.
    build.onLoad({ filter: /[\\/]@deepseek-ai[\\/]dsh-subprocess-local[\\/]lib[\\/]runner-launch-[\w-]+\.js$/ }, ({ path }) =>
      adapt(path,
        ['[process.execPath, fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner"))]',
          `[process.execPath, ...${JSON.stringify(flags)}, fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner")), "--"]`],
        ["const entry = invocation.at(-1);", 'const entry = invocation.at(-1) === "--" ? invocation.at(-2) : invocation.at(-1);']));
    build.onLoad({ filter: /[\\/]@deepseek-ai[\\/]dsh-sandbox-local[\\/]lib[\\/]index\.js$/ }, ({ path }) =>
      adapt(path, ["[process.execPath, builtEntry]", `[process.execPath, ...${JSON.stringify(flags)}, builtEntry]`]));
    build.onResolve({ namespace: "node", filter: /^module$/ }, ({ importer }) => {
      if (/[\\/]@openma[\\/]deepseek-harness-acp[\\/]dist[\\/]bin\.js$/.test(importer)) {
        return { namespace: "dsh", path: "module" };
      }
      if (/[\\/]@deepseek-ai[\\/]dsh-ptc-runtime-node[\\/]lib[\\/]index\.js$/.test(importer)) {
        return { namespace: "dsh", path: "ptc" };
      }
    });
    build.onLoad({ namespace: "dsh", filter: /^module$/ }, () => ({
      loader: "object", exports: { ...module, registerHooks },
    }));
    build.onLoad({ namespace: "dsh", filter: /^ptc$/ }, () => ({
      loader: "object", exports: { ...module, stripTypeScriptTypes, bunPtcArgs },
    }));
  },
});
