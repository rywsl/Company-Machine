import { expect, test } from "bun:test";
import { DependentKernel, dependentEqual, parseDependentTerm } from "./dependent";

test("dependent kernel infers universes and Pi types", () => {
  const kernel = new DependentKernel();
  expect(kernel.infer(parseDependentTerm("Nat"))).toEqual({ kind: "sort", level: 0 });
  expect(kernel.infer(parseDependentTerm("Type0"))).toEqual({ kind: "sort", level: 1 });
  expect(kernel.infer(parseDependentTerm("Type1"))).toEqual({ kind: "sort", level: 2 });
  expect(kernel.infer(parseDependentTerm("Type2"))).toEqual({ kind: "sort", level: 3 });
  const identityType = parseDependentTerm("Pi (A:Type0) -> Pi (x:A) -> A");
  expect(kernel.infer(identityType)).toEqual({ kind: "sort", level: 1 });
});

test("dependent kernel computes Pi universes without truncating Type1", () => {
  const kernel = new DependentKernel();
  expect(kernel.infer(parseDependentTerm("Pi (A:Type1) -> A"))).toEqual({ kind: "sort", level: 2 });
  expect(kernel.infer(parseDependentTerm("Pi (A:Type2) -> Pi (x:A) -> A"))).toEqual({ kind: "sort", level: 3 });
});

test("dependent kernel rejects invalid universe levels", () => {
  const kernel = new DependentKernel();
  expect(() => kernel.infer({ kind: "sort", level: -1 })).toThrow(/universe level/);
  expect(() => kernel.infer({ kind: "sort", level: Number.MAX_SAFE_INTEGER + 1 })).toThrow(/universe level/);
  expect(() => kernel.infer({ kind: "sort", level: Number.MAX_SAFE_INTEGER })).toThrow(/universe level/);
});

test("dependent kernel checks annotated lambda and beta reduces application", () => {
  const kernel = new DependentKernel();
  const identity = parseDependentTerm("fun (x:Nat) => x");
  const identityType = parseDependentTerm("Pi (x:Nat) -> Nat");
  kernel.check(identity, identityType);
  const applied = parseDependentTerm("(fun (x:Nat) => x) zero");
  expect(dependentEqual(kernel.normalize(applied), parseDependentTerm("zero"))).toBe(true);
  expect(kernel.infer(applied)).toEqual({ kind: "var", name: "Nat" });
});

test("dependent kernel rejects unbound and non-function applications", () => {
  const kernel = new DependentKernel();
  expect(() => kernel.infer(parseDependentTerm("missing"))).toThrow(/unbound name/);
  expect(() => kernel.infer(parseDependentTerm("zero true"))).toThrow(/not a Pi type/);
});

test("dependent kernel avoids capture during beta reduction", () => {
  const kernel = new DependentKernel();
  const term = parseDependentTerm("(fun (x:Nat) => fun (y:Nat) => x) y");
  const normalized = kernel.normalize(term);
  expect(normalized).toEqual({ kind: "lam", param: "y_1", paramType: { kind: "var", name: "Nat" }, body: { kind: "var", name: "y" } });
});

test("dependent definitional equality is alpha-equivalent for binders but keeps free names nominal", () => {
  expect(dependentEqual(parseDependentTerm("Pi (x:Nat) -> x"), parseDependentTerm("Pi (y:Nat) -> y"))).toBe(true);
  expect(dependentEqual(parseDependentTerm("fun (x:Nat) => x"), parseDependentTerm("fun (y:Nat) => y"))).toBe(true);
  expect(dependentEqual(parseDependentTerm("fun (x:Nat) => y"), parseDependentTerm("fun (z:Nat) => x"))).toBe(false);
});
