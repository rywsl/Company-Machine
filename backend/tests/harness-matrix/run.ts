import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { cellName, cells, runtimes, scenarios, type Scope } from "./catalog";

export type Outcome = { name: string; error?: string };

// Never forward the caller's environment or working directory to a scenario.
// In particular, Bun's default dotenv loading and package fetches must be off.
export async function runIsolated(runtime: string, scope?: Scope): Promise<Outcome[]> {
  assert(runtimes.some(id => id === runtime), "unknown matrix runtime");
  if (scope) assert(Object.hasOwn(scenarios, scope), "unknown matrix group");
  const home = mkdtempSync(join(tmpdir(), "mao-acp-matrix-"));
  try {
    const child = Bun.spawn([
      process.execPath, "--no-env-file", "--no-install", join(import.meta.dir, "worker.ts"), runtime, ...(scope ? [scope] : []),
    ], {
      cwd: home, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 120_000,
      ...(process.platform==="win32" && {windowsHide:true}),
      env: {
        ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR }),
        NODE_ENV: "test", PATH: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        TMP: home, TEMP: home, TMPDIR: home, FACTORY_ROOT: home,
      },
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    if (code !== 0) throw new Error(runtime + " matrix worker failed (" + code + ")\n" + stderr + stdout);
    const outcomes: Outcome[] = JSON.parse(stdout);
    assert.deepEqual(outcomes.map(item => item.name),
      cells.filter(cell => !scope || cell.scope === scope).map(cell => cellName(runtime, cell)), "missing or duplicate cells");
    return outcomes;
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (import.meta.main) {
  const [runtime, scope] = process.argv.slice(2);
  for (const id of runtime ? [runtime] : runtimes) {
    const results = await runIsolated(id, scope as Scope | undefined);
    const failures = results.filter(row => row.error);
    for (const failure of failures) console.error(failure.name, failure.error);
    console.log(id, results.length - failures.length, "passed,", failures.length, "failed");
    if (failures.length) process.exitCode = 1;
  }
}
