import * as module from "node:module";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Bun resolves bare package names through NODE_PATH at process startup.
// The adapter must still select and verify its own runtime. Reject a
// different resolved tree instead of silently loading an unrelated copy.
function registerHooks({ resolve }) {
  const name = "@deepseek-ai/dsh/package.json";
  const expected = fileURLToPath(resolve(name).url);
  const actual = Bun.resolveSync(name, process.argv[1]);
  if (realpathSync(actual) !== realpathSync(expected)) throw new Error("DeepSeek Harness 运行包路径不匹配");
}

// The workflow plugin imports this eagerly even for ordinary ACP sessions.
// Its program runner needs Node's VM and sandbox hooks, which a TypeScript
// transpiler cannot provide. Reject a PTC program before the runner starts.
function stripTypeScriptTypes() {
  throw new Error("DeepSeek PTC 需要 Node.js VM 沙箱，当前 Bun 运行时不支持执行 PTC 程序");
}

Bun.plugin({
  name: "dsh-acp",
  setup(build) {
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
      loader: "object", exports: { ...module, stripTypeScriptTypes },
    }));
  },
});
