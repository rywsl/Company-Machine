import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { stripTypeScriptTypes as strip } from "../../deploy/harness/deepseek-ptc-types.mjs";

test("DeepSeek PTC keeps per-call wrapper offsets, await, return and multiline strings", async () => {
  function body(program: string) {
    const output = strip("async function __dsh_program__() {\n" + program + "\n}");
    return output.slice(35, output.length - 2);
  }
  expect(body("interface Empty {}")).toBe("");
  const strict = body("'use strict'; const read = function (): unknown { return this; }; return read();");
  expect(await runInNewContext(`(async () => {${strict}})()`)).toBeUndefined();
  const js = body('const value: number = await Promise.resolve(42); return `result:\n  ${value}`');
  expect(await runInNewContext(`(async () => {${js}})()`)).toBe("result:\n  42");
});

test("DeepSeek PTC preserves script declarations, last expressions and runtime environment", () => {
  const js = strip(`
    import type { Unused } from "./missing";
    interface Value { amount: number }
    const read = <T extends Value>(obj: T): number => obj.amount;
    const answer = read<Value>({ amount: 42 });
    answer
  `);
  expect(runInNewContext(js)).toBe(42);
  expect(runInNewContext(strip("6 * 7"))).toBe(42);
  expect(runInNewContext(strip("process.env.NODE_ENV"), { process: { env: {} } })).toBeUndefined();
  expect(runInNewContext(strip('"use strict"; (function () { return this; })()'))).toBeUndefined();
  expect(runInNewContext(strip('/* header */ "custom"; "use strict"; (function (): unknown { return this; })()'))).toBeUndefined();
  expect(runInNewContext(strip('(function (): boolean { return this === globalThis; })()'))).toBe(true);
  expect(strip('const mod: unknown = await import("./fixture.mjs"); mod')).toContain("await import(");
});

test("DeepSeek PTC rejects TypeScript transforms while allowing literal and comment text", () => {
  for (const source of [
    "enum /* value */ Color { Blue }",
    "namespace Sample.Nested { export const n = 1 }",
    "module Sample { export const n = 1 }",
    "class Item { constructor(x: number, /* property */ readonly id: number) {} }",
    "class Item { constructor(public readonly id: number) {} }",
    'import fs = require("fs")',
    "export = 42",
    "@decorate class Item {}",
  ]) expect(() => strip(source)).toThrow();
  const js = strip(`
    // enum Color { Blue }
    type Items = (readonly string[]);
    class Item { public readonly text: string = "namespace Sample"; }
    const module = new Item();
    /namespace Sample/.test((module as Item).text) && \`@decorate\`
  `);
  expect(runInNewContext(js)).toBe("@decorate");
});

test("DeepSeek PTC disables Bun macros before sandbox startup", () => {
  for (const specifier of ['"macro:./missing"', '"./missing" with { type: "macro" }']) {
    expect(() => strip(`import { run } from ${specifier}; run()`)).toThrow("Macros are disabled");
  }
});

test("DeepSeek PTC launches a Bun child without Node and exchanges multiple private pipe messages", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao ptc "));
  try {
    const lib = join(root, "node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib");
    const preload = join(import.meta.dir, "../../deploy/harness/deepseek-bun.mjs");
    // Exercise the pinned launch seam with a minimal offline provider. The
    // optional verify-deepseek-ptc script exercises the actual vendor protocol.
    await Bun.write(join(lib, "index.js"), `import { stripTypeScriptTypes } from "node:module";
      const bootstrapArgs = () => ["--experimental-vm-modules", import.meta.dir + "/process.js", "65536"];
      export function launch() {
        const executable = process.execPath, packaged = false, heapFlag = "--max-old-space-size=128";
        return [executable, ...packaged ? [] : [heapFlag],
\t\t\t...bootstrapArgs(this.ctx.fs, this.config.launch, this.config.maxMessageBytes)];
      }
      export const code = stripTypeScriptTypes("const sum: number = 42; sum");
    `);
    await Bun.write(join(lib, "process.js"), `
      import { Socket } from "node:net";
      import { registerHooks } from "node:module";
      import assert from "node:assert/strict";
      assert.throws(() => registerHooks({}), /DeepSeek PTC/);
      assert.equal(Bun.which("node"), null);
      assert.equal(process.env.WORKSPACE_SECRET, undefined);
      assert.deepEqual(process.argv.slice(2), ["65536", "128"]);
      const ctl = new Socket({ fd: 7 });
      ctl.on("data", chunk => setTimeout(() => ctl.write("ack" + chunk), 10));
      ctl.write("ready");
      console.log("ordinary output");
    `);
    await Bun.write(join(root, ".env"), "WORKSPACE_SECRET=unexpected");
    await Bun.write(join(root, "bunfig.toml"), 'preload = ["./unexpected.js"]');
    await Bun.write(join(root, "unexpected.js"), 'await Bun.write("preload-ran", "unexpected")');
    const host = join(root, "probe.mjs");
    await Bun.write(host, `
      import assert from "node:assert/strict";
      import { spawn } from "node:child_process";
      import { launch, code } from "./node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/index.js";
      assert.doesNotMatch(code, /: number/);
      const provider = { ctx: { fs: {} }, config: { launch: {}, maxOldGenerationSizeMb: 128 } };
      assert.throws(() => launch.call({ ...provider, ctx: { fs: { processPathFromHostPath() {} } } }), /DeepSeek PTC/);
      provider.ctx.fs.processPathFromHostPath = path => path;
      const argv = launch.call(provider);
      assert.equal(argv[0], process.execPath);
      assert.equal(argv.some(arg => /^--(max-old-space-size|experimental-vm)/.test(arg)), false);
      const denied = Bun.spawnSync(argv, { env: { PATH: process.cwd() }, timeout: 5000 });
      assert.notEqual(denied.exitCode, 0);
      assert.match(denied.stderr.toString(), /DeepSeek PTC/);
      const child = spawn(argv[0], argv.slice(1), {
        env: { PATH: process.cwd(), DSH_SUBPROCESS_CONTROL: "pipe" },
        stdio: ["ignore","inherit","inherit","ignore","ignore","ignore","ignore","pipe"],
        windowsHide: true,
      });
      const channel = child.stdio[7];
      const received = [];
      const timer = setTimeout(() => child.kill(), 8000);
      channel.on("data", bytes => {
        received.push(String(bytes));
        if (received.length === 3) child.kill();
        else channel.write(String(received.length));
      });
      await new Promise(resolve => child.once("exit", resolve));
      clearTimeout(timer);
      channel.destroy();
      assert.deepEqual(received, ["ready", "ack1", "ack2"]);
      console.log(Bun.version);
    `);
    const child = Bun.spawnSync([process.execPath, "--no-env-file", "--no-install",
      process.platform === "win32" ? "--config=NUL" : "--config=/dev/null", "--preload", preload, host],
    { env: { PATH: root }, cwd: root, timeout: 22000 });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString().trim().split(/\r?\n/)).toEqual(["ordinary output", Bun.version]);
    expect(existsSync(join(root, "preload-ran"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
