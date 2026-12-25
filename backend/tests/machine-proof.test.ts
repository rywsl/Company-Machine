import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildRuleProgram } from "../mrl/rules";
import { scriptBoundary } from "../src/script-boundary";

// Derive the domain separately so deleting an input from the runtime breaks the proof binding.
function exportDecisions() {
  const source = readFileSync("spec/mrl/machine/script-boundary.mrl", "utf8");
  const program = buildRuleProgram([{ name: "machine/script-boundary.mrl", source }]);
  const lines = ["-- Revision " + scriptBoundary.revision];
  for (const origin of ["current","other","foreman","missing"] as const) {
    for (const trigger of ["transient","fault","unknown"] as const) {
      for (const retries of ["open","spent"] as const) for (const repairs of ["open","spent"] as const) {
        const frame: Parameters<typeof scriptBoundary.decide>[0] = [origin, trigger, retries, repairs];
        const rows = program.evaluate({ frame: [frame] }, 256).rowsOf("decision");
        const { action, responsible, claimSeconds } = scriptBoundary.decide(frame);
        expect(rows).toEqual([[action, responsible, claimSeconds]]);
        const key = frame.map(x => x === "open" ? ".openBudget" : "." + x).join(", ");
        lines.push(`  | ${key} => [⟨.${action}, .${responsible}, ${claimSeconds}⟩]`);
      }
    }
  }
  expect(lines.length).toBe(scriptBoundary.size + 1);
  return lines.join("\n");
}

test("the shipped Lean decision table is exactly the one evaluated and dispatched by MAO", { timeout: 60_000 }, () => {
  const path = "spec/mrl/machine/ScriptBoundary.lean";
  const proof = readFileSync(path, "utf8").replaceAll("\r\n","\n");
  const body = /-- BEGIN TABLE\n([\s\S]+?)\n-- END TABLE/.exec(proof)?.[1];
  expect(body).toBe(exportDecisions());
  expect(proof).not.toMatch(/\b(sorry|admit|axiom|native_decide|unsafe|partial|skipKernelTC)\b/);
  // No new toolchain dependency for Bun users. With LEAN_EXE set, fail if the proof or the negative control fails.
  if (!process.env.LEAN_EXE) return;
  const lean = process.env.LEAN_EXE;
  const result = Bun.spawnSync([lean, "--trust=0", path], { stdout:"pipe", stderr:"pipe" });
  expect(result.exitCode).toBe(0);
  const log = new TextDecoder().decode(result.stdout);
  expect(log).not.toContain("sorryAx");
  for (const name of ["exact_decision","total_unique","guarded","retry_bounded"]) {
    expect(log).toContain("'MAO.ScriptBoundary." + name + "'");
  }
  const changed = proof.replace("[⟨.reconcile, .author, 60⟩]", "[⟨.retry, .author, 0⟩]");
  expect(changed).not.toBe(proof);
  const rejected = Bun.spawnSync([lean, "--trust=0", "--stdin"], {
    stdin: new TextEncoder().encode(changed), stdout:"pipe", stderr:"pipe",
  });
  expect(rejected.exitCode).not.toBe(0);
  expect(new TextDecoder().decode(rejected.stdout)).toContain("Trigger.unknown");
});
