import { expect, test } from "bun:test";
import { parseDependentTerm } from "./dependent";
import { MrlKernelError } from "./kernel";
import { boolDeclaration, InductiveKernel, natDeclaration, type InductiveCase, type InductiveDeclaration, type InductiveTerm } from "./inductive";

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
  expect(() => kernel.infer({ kind: "match", scrutinee: value, cases: [...cases, cases[1]] })).toThrow(/duplicate|redundant/);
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
  ] })).toThrow(/binder count|arity|expects/);
});

test("induction exposes direct recursive hypotheses and normalizes them", () => {
  const kernel = new InductiveKernel();
  const cases = [
    { pattern: { constructor: "zero", binders: [] }, body: zero as InductiveTerm },
    {
      pattern: { constructor: "succ", binders: ["n"], inductionBinders: ["ih"] },
      body: { kind: "var", name: "ih" } as InductiveTerm,
    },
  ];
  const term: InductiveTerm = { kind: "induction", value: succ(succ(zero)), cases };
  expect(kernel.infer(term)).toEqual({ kind: "var", name: "Nat" });
  expect(kernel.normalize(term)).toEqual(zero);
  expect(kernel.eliminate(succ(zero), cases)).toEqual(zero);
  expect(() => kernel.infer({
    kind: "match",
    scrutinee: succ(zero),
    cases,
  })).toThrow(/only valid in induction/);
});

test("bounded dependent induction checks an explicit motive at each constructor", () => {
  const kernel = new InductiveKernel();
  const motive = parseDependentTerm("fun (n: Nat) => Bool");
  const cases: InductiveCase[] = [
    { pattern: { constructor: "zero", binders: [] }, body: { kind: "ctor", name: "true", args: [] } },
    {
      pattern: { constructor: "succ", binders: ["n"], inductionBinders: ["ih"] },
      body: { kind: "var", name: "ih" },
    },
  ];
  const term: InductiveTerm = { kind: "induction", value: succ(zero), cases, motive };
  expect(kernel.infer(term)).toEqual({ kind: "var", name: "Bool" });
  expect(kernel.normalize(term)).toEqual({ kind: "ctor", name: "true", args: [] });
  expect(() => kernel.infer({ ...term, motive: parseDependentTerm("fun (n: Bool) => Bool") })).toThrow(/motive/);
  expect(() => kernel.infer({ ...term, motive: parseDependentTerm("Bool") })).toThrow(/motive/);
});

test("induction rejects an unsupported all-recursive motive", () => {
  const loopDeclaration: InductiveDeclaration = {
    name: "Loop",
    constructors: [{ name: "step", fields: [{ name: "next", type: { kind: "var", name: "Loop" } }] }],
  };
  const kernel = new InductiveKernel([loopDeclaration]);
  expect(() => kernel.infer({
    kind: "induction",
    value: { kind: "ctor", name: "step", args: [{ kind: "ctor", name: "step", args: [{ kind: "var", name: "x" }] }] },
    cases: [{
      pattern: { constructor: "step", binders: ["n"], inductionBinders: ["ih"] },
      body: { kind: "var", name: "ih" },
    }],
  }, new Map([["x", { kind: "var", name: "Loop" }]]))).toThrow(/non-recursive branch/);
});

test("inductive declarations reject unknown and non-type field declarations", () => {
  const codeOf = (run: () => unknown): string => {
    try { run(); } catch (error) { return error instanceof MrlKernelError ? error.code : "unexpected"; }
    return "none";
  };
  expect(codeOf(() => new InductiveKernel([{
    name: "BadReference",
    constructors: [{ name: "bad", fields: [{ type: { kind: "var", name: "Missing" } }] }],
  }]))).toBe("MRL-IND-FIELD");
  expect(codeOf(() => new InductiveKernel([{
    name: "BadValue",
    constructors: [{ name: "bad", fields: [{ type: parseDependentTerm("zero") }] }],
  }]))).toBe("MRL-IND-FIELD");
  expect(codeOf(() => new InductiveKernel([{
    name: "BadFieldName",
    constructors: [{ name: "bad", fields: [
      { name: "value", type: parseDependentTerm("Nat") },
      { name: "value", type: parseDependentTerm("Nat") },
    ] }],
  }]))).toBe("MRL-IND-FIELD");
});

test("mutual inductive declarations resolve cross-group fields atomically", () => {
  const kernel = new InductiveKernel();
  kernel.addMutual([
    { name: "Even", constructors: [{ name: "evenZero", fields: [] }, { name: "evenNext", fields: [{ name: "odd", type: { kind: "var", name: "Odd" } }] }] },
    { name: "Odd", constructors: [{ name: "oddNext", fields: [{ name: "even", type: { kind: "var", name: "Even" } }] }] },
  ]);
  expect(kernel.infer({ kind: "ctor", name: "evenZero", args: [] })).toEqual({ kind: "var", name: "Even" });
  expect(kernel.infer({ kind: "ctor", name: "oddNext", args: [{ kind: "ctor", name: "evenZero", args: [] }] })).toEqual({ kind: "var", name: "Odd" });
  expect(() => new InductiveKernel().addMutual([
    { name: "MutualA", constructors: [{ name: "a", fields: [] }] },
    { name: "MutualA", constructors: [{ name: "b", fields: [] }] },
  ])).toThrow(/duplicate inductive/);
});

test("inductive declarations enforce bounded strict positivity", () => {
  const codeOf = (run: () => unknown): string => {
    try { run(); } catch (error) { return error instanceof MrlKernelError ? error.code : "unexpected"; }
    return "none";
  };
  expect(codeOf(() => new InductiveKernel([{
    name: "Positive",
    constructors: [{ name: "wrap", fields: [{ type: parseDependentTerm("Nat -> Positive") }] }],
  }]))).toBe("none");
  expect(codeOf(() => new InductiveKernel([{
    name: "Negative",
    constructors: [{ name: "unwrap", fields: [{ type: parseDependentTerm("Negative -> Nat") }] }],
  }]))).toBe("MRL-IND-POSITIVITY");
  const atomic = new InductiveKernel();
  expect(codeOf(() => atomic.addMutual([
    { name: "MutualPositive", constructors: [{ name: "positive", fields: [{ type: parseDependentTerm("Nat -> MutualNegative") }] }] },
    { name: "MutualNegative", constructors: [{ name: "negative", fields: [{ type: parseDependentTerm("MutualPositive -> Nat") }] }] },
  ]))).toBe("MRL-IND-POSITIVITY");
  expect(atomic.declaration("MutualPositive")).toBeUndefined();
});

test("match and induction use nested bounded pattern coverage", () => {
  const optionBool: InductiveDeclaration = {
    name: "OptionBool",
    constructors: [
      { name: "none", fields: [] },
      { name: "some", fields: [{ name: "value", type: parseDependentTerm("Bool") }] },
    ],
  };
  const kernel = new InductiveKernel([natDeclaration, boolDeclaration, optionBool]);
  const complete: InductiveCase[] = [
    { pattern: { constructor: "none", binders: [] }, body: { kind: "ctor", name: "true", args: [] } as InductiveTerm },
    { pattern: { constructor: "some", binders: ["value"], subpatterns: [{ kind: "ctor", name: "true", args: [] }] }, body: { kind: "ctor", name: "true", args: [] } as InductiveTerm },
    { pattern: { constructor: "some", binders: ["value"], subpatterns: [{ kind: "ctor", name: "false", args: [] }] }, body: { kind: "ctor", name: "false", args: [] } as InductiveTerm },
  ];
  expect(kernel.infer({ kind: "match", scrutinee: { kind: "ctor", name: "none", args: [] }, cases: complete })).toEqual({ kind: "var", name: "Bool" });
  expect(kernel.normalize({ kind: "match", scrutinee: { kind: "ctor", name: "some", args: [{ kind: "ctor", name: "false", args: [] }] }, cases: complete })).toEqual({ kind: "ctor", name: "false", args: [] });
  expect(() => kernel.infer({
    kind: "induction",
    value: { kind: "ctor", name: "some", args: [{ kind: "ctor", name: "true", args: [] }] },
    cases: complete.slice(0, 2),
  })).toThrow(/non-exhaustive/);
});
