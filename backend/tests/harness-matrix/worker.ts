import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { cellName, cells, runtimes } from "./catalog";
import type { Outcome } from "./run";

// No application module is loaded until the process and network guards are installed.
const [id, scope] = process.argv.slice(2);
const runtime = runtimes.find(value => value === id);
assert(runtime && process.env.NODE_ENV === "test");
const root = realpathSync(process.cwd());
for (const key of ["HOME", "USERPROFILE", "FACTORY_ROOT", "TMPDIR", "PATH"]) {
  assert.equal(realpathSync(process.env[key]!), root, "matrix requires an isolated " + key);
}
assert(!Object.keys(process.env).some(key => /API_KEY|TOKEN|CREDENTIAL|PASSWORD|SECRET|^MAO_/i.test(key)));
const violations: string[] = [];
function forbid(target: object, names: string[]) {
  for (const name of names) {
    if (!(name in target)) continue;
    Object.defineProperty(target, name, { configurable: false, writable: false, value: function () {
      violations.push(name);
      throw new Error("external operation in static matrix: " + name);
    } });
  }
}
forbid(globalThis, ["fetch", "WebSocket", "EventSource"]);
forbid(Bun, ["spawn", "spawnSync", "connect", "listen", "serve"]);
const { officialHarnesses } = await import("../../src/harness");
assert.deepEqual(officialHarnesses().map(def => def.id).sort(), [...runtimes].sort(), "uncovered Harness");
const outcomes: Outcome[] = [];
for (const cell of cells) {
  if (scope && cell.scope !== scope) continue;
  const name = cellName(runtime, cell);
  try {
    switch (cell.scope) {
      case "common": await (await import("./common")).runCommon(runtime, cell.role, cell.scenario); break;
      case "operator": await (await import("./operator")).runOperator(runtime, cell.scenario); break;
      case "foreman": await (await import("./foreman")).runForeman(runtime, cell.scenario); break;
    }
    outcomes.push({ name });
  } catch (error) {
    outcomes.push({ name, error: (error instanceof Error ? error.message + "\n" + error.stack : String(error)) || "unknown error" });
  }
}
assert.deepEqual(violations, [], "an external operation was attempted, even if caught");
console.log(JSON.stringify(outcomes));
