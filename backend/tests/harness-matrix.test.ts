import { expect, test } from "bun:test";
import { cellName, cells, expected, runtimes, scenarios } from "./harness-matrix/catalog";
import { runIsolated, type Outcome } from "./harness-matrix/run";

test("covers every official Harness and role with unique offline ACP scenarios", () => {
  expect(runtimes).toHaveLength(8);
  for (const group of Object.values(scenarios)) expect(group).toHaveLength(10);
  expect(expected).toHaveLength(320);
  expect(new Set(expected).size).toBe(expected.length);
});

// One isolated process per adapter. Each named case still has its own assertion
// result in the Bun report, including scenarios which use the same production run.
for (const runtime of runtimes) {
  let results: Promise<Outcome[]> | undefined;
  for (const [index, cell] of cells.entries()) {
    const name = cellName(runtime, cell);
    test(name, { timeout: 135_000 }, async () => {
      results ??= runIsolated(runtime);
      const outcome = (await results)[index];
      expect(outcome.name).toBe(name);
      if (outcome.error) throw new Error(outcome.error);
    });
  }
}
