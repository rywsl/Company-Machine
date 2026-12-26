import { expect, test } from "bun:test";
import { parseDependentTerm } from "./dependent";
import { boolDeclaration, InductiveKernel, natDeclaration, type InductiveTerm } from "./inductive";

const zero: InductiveTerm = { kind: "ctor", name: "zero", args: [] };
const succ = (value: InductiveTerm): InductiveTerm => ({ kind: "ctor", name: "succ", args: [value] });

test("inductive kernel checks Nat and Bool constructors", () => {
  const kernel = new InductiveKernel();
  expect(kernel.infer(zero)).toEqual({ kind: "var", name: "Nat" });
  expect(kernel.infer({ kind: "ctor", name: "true", args: [] })).toEqual({ kind: "var", name: "Bool" });
  expect(() => kernel.infer({ kind: "ctor", name: "succ", args: [zero, zero] })).toThrow(/expects/);
  expect(() => kernel.infer({ kind: "ctor", name: "succ", args: [{ kind: "ctor", name: "true", args: [] }] })).toThrow(/wrong type/);
});

test("inductive eliminators require total coverage and normalize constructor branches", () => {
  const kernel = new InductiveKernel();
  const value = succ(zero);
  const cases = [
    { pattern: { constructor: "zero", binders: [] }, body: { kind: "ctor", name: "true", args: [] } as InductiveTerm },
    { pattern: { constructor: "succ", binders: ["n"] }, body: { kind: "ctor", name: "false", args: [] } as InductiveTerm },
  ];
  const term: InductiveTerm = { kind: "match", scrutinee: value, cases };
  kernel.check(term, parseDependentTerm("Bool"));
  expect(kernel.normalize(term)).toEqual({ kind: "ctor", name: "false", args: [] });
  expect(kernel.eliminate(value, cases)).toEqual({ kind: "ctor", name: "false", args: [] });
  expect(() => kernel.infer({ kind: "match", scrutinee: value, cases: [cases[0]] })).toThrow(/non-exhaustive/);
  expect(() => kernel.infer({ kind: "match", scrutinee: value, cases: [...cases, cases[1]] })).toThrow(/duplicate/);
});

test("inductive branch binders carry constructor field types", () => {
  const kernel = new InductiveKernel([natDeclaration, boolDeclaration]);
  const cases = [
    { pattern: { constructor: "zero", binders: [] }, body: zero as InductiveTerm },
    { pattern: { constructor: "succ", binders: ["n"] }, body: { kind: "var", name: "n" } as InductiveTerm },
  ];
  const term: InductiveTerm = { kind: "induction", value: succ(zero), cases };
  expect(kernel.infer(term)).toEqual({ kind: "var", name: "Nat" });
  expect(kernel.normalize(term)).toEqual(zero);
  expect(() => kernel.infer({ kind: "match", scrutinee: succ(zero), cases: [
    { pattern: { constructor: "zero", binders: [] }, body: zero },
    { pattern: { constructor: "succ", binders: [] }, body: zero },
  ] })).toThrow(/binder count/);
});
