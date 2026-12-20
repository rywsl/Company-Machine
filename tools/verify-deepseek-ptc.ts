// Offline integration check against the provisioned DeepSeek package tree.
// Only the fixed programs below run with full access, in a disposable directory.
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const [modules, flag, ...extra] = process.argv.slice(2);
assert(modules && isAbsolute(modules) && (!flag || flag === "--read-only") && !extra.length,
  "Expected an absolute DeepSeek node_modules directory and optional --read-only");
assert.equal(realpathSync(process.env.NODE_PATH ?? "."), realpathSync(modules), "NODE_PATH must point to the supplied package tree");
const load = (name: string) => import(join(modules, "@deepseek-ai", name, "lib", "index.js"));
const { Context } = await load("cordis");
const { LocalSubprocessRuntime } = await load("dsh-subprocess-local");
const { NodePtcRuntime } = await load("dsh-ptc-runtime-node");
const { SandboxUnavailableError } = await load("dsh-sandbox");
const cwd = mkdtempSync(join(tmpdir(), "mao deepseek ptc "));
process.env.MAO_PTC_PARENT_MARKER = "must not reach program";

async function verify(executionMode: string, readOnly = false) {
  const ctx = new Context();
  try {
    ctx.provide("fs", { processPathFromHostPath: (path: string) => path });
    ctx.provide("sandboxPolicy", { defaultMode: "read-only" });
    let attempts = 0;
    if (readOnly) {
      const { LocalSandboxProvider } = await load("dsh-sandbox-local");
      new LocalSandboxProvider(ctx, { runnerCommand: [], runnerFailureSignatures: [], probeTimeoutMs: 5000 });
    } else {
      ctx.provide("sandbox", {
        confine() {
          attempts++;
          throw new SandboxUnavailableError("read-only", "intentional rejection");
        },
      });
    }
    const launches: string[][] = [];
    class ObservedSubprocess extends LocalSubprocessRuntime {
      spawn(spec: { argv: string[] }) {
        launches.push(spec.argv);
        return super.spawn(spec);
      }
    }
    new ObservedSubprocess(ctx);
    const maxOutputBytes = 4096;
    const runtime = new NodePtcRuntime(ctx, {
      executionMode, scriptPersistence: executionMode === "vm-script",
      timeoutMs: 15000, maxTimeoutMs: 30000, maxOutputBytes, maxMessageBytes: 65536,
      maxOldGenerationSizeMb: 128, maxPendingCalls: 8, stopGraceMs: 150, graceMs: 500,
    });
    const owner = {};
    const cancel = new AbortController();
    let sums = 0;
    const bindings = [{ global: "calc", functions: {
      async sum({ x, y }: { x: number; y: number }) { sums++; return x + y; },
      async cancel() { cancel.abort(); return true; },
    } }];
    function run(program: string, options: {
      stateOwner?: object; signal?: AbortSignal; timeoutMs?: number; mode?: string; bindings?: typeof bindings;
    } = {}) {
      const { mode = "danger-full-access", ...overrides } = options;
      return runtime.run(runtime.resolve({
        cwd, program, bindings, stateOwner: owner, sandboxPolicy: { mode, workspaceRoot: cwd }, ...overrides,
      }));
    }
    if (readOnly) {
      const probe = join(cwd, "probe.txt");
      writeFileSync(probe, "unchanged");
      const result = await run(`
        const fs = await import("node:fs");
        const before = fs.readFileSync("./probe.txt", "utf8");
        try { fs.writeFileSync("./probe.txt", "changed"); }
        catch (error) { return [before, error.code]; }
        return [before, "write succeeded"];
      `, { mode: "read-only" });
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.value[0], "unchanged");
      assert.match(result.value[1], /^(EACCES|EPERM|EROFS)$/);
      assert.equal(readFileSync(probe, "utf8"), "unchanged");
      console.log("DeepSeek PTC read-only sandbox OK");
      return;
    }

    const prefix = executionMode === "per-call" ? "return " : "";
    const denied = await run(`${prefix}await calc.sum({ x: 1, y: 2 })`, { mode: "read-only", stateOwner: {} });
    assert.equal(denied.error?.kind, "sandbox-unavailable", denied.error?.message);
    assert.equal(attempts, 1);
    assert.equal(launches.length, 0);
    assert.equal(sums, 0);

    const initial = await run(`
      const oldSum = calc.sum;
      const total: number = await calc.sum({ x: 39, y: 3 });
      console.log("sum", total);
      const fixture = await import("./fixture.mjs");
      ${prefix}[total, fixture.answer, process.versions.bun, Object.keys(process.env).length, process.pid,
        (await import("node:process")).env.MAO_PTC_PARENT_MARKER ?? null, process.env.MAO_PTC_DOTENV_MARKER ?? null]
    `);
    assert.equal(initial.error, undefined, initial.error?.message);
    assert.deepEqual(initial.value.slice(0, 4), [42, 42, Bun.version, 0]);
    assert.notEqual(initial.value[4], process.pid);
    assert.deepEqual(initial.value.slice(5), [null, null]);
    assert.equal(initial.outputTruncated, undefined);
    assert(Array.isArray(initial.output));
    assert.equal(initial.output.map((entry: { type: string; text: string }) => {
      assert.equal(entry.type, "text");
      assert.equal(typeof entry.text, "string");
      return entry.text;
    }).join("").trim(), "sum 42");
    assert.equal(sums, 1);
    assert.equal(launches.length, 1);
    assert.equal(realpathSync(launches[0][0]), realpathSync(process.execPath));
    assert(launches[0].includes("--no-env-file"));
    assert(launches[0].includes("--no-install"));
    assert(launches[0].includes(process.platform === "win32" ? "--config=NUL" : "--config=/dev/null"));
    const inspect = `${prefix}typeof total === "undefined" ? null : total`;
    assert.equal((await run(inspect)).value, prefix ? null : 42);
    if (!prefix) {
      const revoked = await run("await oldSum({ x: 1, y: 2 })", { bindings: [] });
      assert.equal(revoked.error?.kind, "exception");
      assert.match(revoked.error.message, /binding is unavailable/i);
      assert.equal(sums, 1);
    }
    assert.equal((await run(inspect, { stateOwner: {} })).value, null);
    await runtime.release(owner);
    assert.equal((await run(inspect)).value, null);
    assert.equal((await run('throw new Error("fixture failure")')).error?.kind, "exception");
    const truncated = await run('console.log("x".repeat(8192))');
    assert.equal(truncated.error, undefined, truncated.error?.message);
    assert.equal(truncated.outputTruncated, true);
    // The provider counts the JSON array brackets and string quotes against the budget.
    assert.deepEqual(truncated.output, [{ type: "text", text: "x".repeat(maxOutputBytes - 4) }]);
    assert.equal((await run(`${prefix}"x".repeat(8192)`)).error?.kind, "output-limit");
    const aborted = await run("await calc.cancel({}); await new Promise(() => {})", { signal: cancel.signal });
    assert(cancel.signal.aborted);
    assert.equal(aborted.error?.kind, "abort", aborted.error?.message);
    if (!prefix) assert.equal((await run("1")).value, 1);
    // A fresh Windows Job must also start a runner before the deadline.
    const timeout = await run("await new Promise(() => {})", { timeoutMs: prefix ? (process.platform === "win32" ? 15000 : 5000) : 500 });
    assert.equal(timeout.error?.kind, "timeout", timeout.error?.message);
    assert.match(timeout.error.message, /during execution/);
    assert.equal((await run(`${prefix}6 * 7`)).value, 42);
    const oversized = await run('await calc.sum({ x: "a".repeat(66000), y: 0 })');
    assert(oversized.error, "Oversized binding request should be rejected");
    assert.equal(sums, 1);
    if (prefix) {
      // Commit a bounded allocation larger than the 128 MiB allowance.
      const overBudget = await run(`
        await calc.sum({ x: 0, y: 0 });
        const bytes = new Uint8Array(160 * 1024 * 1024).fill(42);
        await new Promise(resolve => setTimeout(resolve, 1000));
        return bytes[0];
      `);
      assert.equal(sums, 2, "Memory-limit probe must start before the worker exits");
      assert.equal(overBudget.error?.kind, "worker-exit", overBudget.error?.message);
      assert.equal((await run("return 42")).value, 42);
    }
    console.log(`DeepSeek PTC ${executionMode} on Bun ${Bun.version} OK`);
  } finally {
    await ctx.fiber.dispose();
  }
}

try {
  writeFileSync(join(cwd, "fixture.mjs"), "export const answer = 42;");
  writeFileSync(join(cwd, ".env"), "MAO_PTC_DOTENV_MARKER=must-not-load\n");
  writeFileSync(join(cwd, "bunfig.toml"), 'preload = ["./unexpected.mjs"]\n');
  writeFileSync(join(cwd, "unexpected.mjs"), 'import { writeFileSync } from "node:fs"; writeFileSync("preload-ran", "unexpected");');
  for (const mode of ["per-call", "persistent-in-memory", "vm-script"]) await verify(mode);
  if (flag === "--read-only") await verify("per-call", true);
  assert(!existsSync(join(cwd, "preload-ran")), "A child executed the workspace bunfig.toml preload");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
