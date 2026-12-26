import { expect, test } from "bun:test";
import { MrlKernelError } from "./kernel";
import { PatternCoverageKernel, type CoverageCase } from "./pattern-coverage";

function errorCode(run: () => unknown): string {
  try { run(); } catch (error) { return error instanceof MrlKernelError ? error.code : "unexpected"; }
  return "none";
}

const kernel = new PatternCoverageKernel([
  { name: "Bool", constructors: [{ name: "true", fields: [] }, { name: "false", fields: [] }] },
  { name: "OptionBool", constructors: [{ name: "none", fields: [] }, { name: "some", fields: [{ type: "Bool" }] }] },
  { name: "Nat", constructors: [{ name: "zero", fields: [] }, { name: "succ", fields: [{ type: "Nat" }] }] },
]);

test("Stage 7 accepts exhaustive and nested constructor patterns", () => {
  const cases: CoverageCase[] = [
    { pattern: { kind: "ctor", name: "none", args: [] } },
    { pattern: { kind: "ctor", name: "some", args: [{ kind: "ctor", name: "true", args: [] }] } },
    { pattern: { kind: "ctor", name: "some", args: [{ kind: "ctor", name: "false", args: [] }] } },
  ];
  expect(kernel.check("OptionBool", cases).cases).toBe(3);
  expect(kernel.check("Nat", [
    { pattern: { kind: "ctor", name: "zero", args: [] } },
    { pattern: { kind: "ctor", name: "succ", args: [{ kind: "wild" }] } },
  ]).declaration).toBe("Nat");
});

test("Stage 7 rejects non-exhaustive, redundant and malformed patterns", () => {
  expect(errorCode(() => kernel.check("OptionBool", [
    { pattern: { kind: "ctor", name: "none", args: [] } },
    { pattern: { kind: "ctor", name: "some", args: [{ kind: "ctor", name: "true", args: [] }] } },
  ]))).toBe("MRL-COVERAGE-NONEXHAUSTIVE");
  expect(errorCode(() => kernel.check("Bool", [
    { pattern: { kind: "wild" } },
    { pattern: { kind: "ctor", name: "true", args: [] } },
  ]))).toBe("MRL-COVERAGE-REDUNDANT");
  expect(errorCode(() => kernel.check("Bool", [{ pattern: { kind: "ctor", name: "true", args: [{ kind: "wild" }] } }]))).toBe("MRL-COVERAGE-ARITY");
});

