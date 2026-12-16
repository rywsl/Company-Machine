import * as module from "node:module";
import { realpathSync } from "node:fs";
import { Duplex } from "node:stream";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

// Bun's Socket cannot adopt the inherited duplex descriptor on every OS.
// Use Bun streams on the same private fd. Keep stdout and stderr separate.
function ControlPipe({ fd }) {
  if (fd !== 7) throw new Error("DeepSeek PTC 控制管道无效");
  const reader = Bun.file(fd).stream().getReader();
  const writer = Bun.file(fd).writer();
  return new Duplex({
    read() {
      reader.read().then(({ done, value }) => this.push(done ? null : value), error => this.destroy(error));
    },
    write(chunk, encoding, callback) {
      try {
        writer.write(chunk);
        Promise.resolve(writer.flush()).then(() => callback(), callback);
      } catch (error) {
        callback(error);
      }
    },
    destroy(error, callback) {
      Promise.allSettled([reader.cancel(), writer.end()]).then(() => callback(error));
    },
  });
}

// JavaScriptCore has no V8 old-space limit. Check resident memory from
// another thread so a synchronous program cannot starve the check.
if (!isMainThread) {
  const limit = process.memoryUsage.rss() + workerData * 1024 * 1024;
  setInterval(() => {
    if (process.memoryUsage.rss() > limit) process.kill(process.pid, "SIGKILL");
  }, 20);
  parentPort.postMessage("ready");
} else {
  const entry = realpathSync(process.argv[1]);
  const mb = Number(process.argv[3]);
  if (!/[\\/]@deepseek-ai[\\/]dsh-ptc-runtime-node[\\/]lib[\\/]process\.js$/.test(entry) ||
      process.env.DSH_SUBPROCESS_CONTROL !== "pipe" || !Number.isSafeInteger(mb) || mb <= 0) {
    throw new Error("DeepSeek PTC 子进程启动参数无效");
  }
  const monitor = new Worker(import.meta.filename, { workerData: mb, env: {}, execArgv: [] });
  await new Promise((resolve, reject) => {
    monitor.once("message", resolve);
    monitor.once("error", reject);
    monitor.once("exit", () => process.exit(1));
  });
  monitor.unref();

  Bun.plugin({
    name: "dsh-ptc",
    setup(build) {
      build.onResolve({ namespace: "node", filter: /^(module|net)$/ }, ({ importer, path }) => {
        if (importer === entry) {
          return { namespace: "ptc", path };
        }
      });
      build.onLoad({ namespace: "ptc", filter: /^module$/ }, () => ({
        loader: "object", exports: {
          ...module,
          registerHooks() { throw new Error("DeepSeek PTC 不支持自定义模块钩子"); },
        },
      }));
      build.onLoad({ namespace: "ptc", filter: /^net$/ }, () => ({
        loader: "object", exports: { Socket: ControlPipe },
      }));
      // Bun resolves AsyncFunction imports against the bootstrap by default.
      build.onResolve({ filter: /^\.\.?\// }, ({ path, importer }) => {
        if (importer === entry) return { path: Bun.resolveSync(path, process.cwd()) };
      });
    },
  });
}
