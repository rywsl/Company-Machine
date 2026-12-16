import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { stripTypeScriptTypes as strip } from "../../deploy/harness/deepseek-ptc-types.mjs";

test("DeepSeek PTC keeps per-call wrapper offsets, await, return and multiline strings", async () => {
  function body(program: string) {
    const output = strip("async function __dsh_program__() {\n" + program + "\n}");
    return output.slice(35, output.length - 2);
  }
  expect(body("interface Empty {}")).toBe("");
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
