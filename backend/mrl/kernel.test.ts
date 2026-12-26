import { expect, test } from "bun:test";
import { MrlKernel, MrlKernelError, parseKernelModule } from "./kernel";

test("MRL kernel parses modules, imports and inductive declarations", () => {
  const module = parseKernelModule(`module NatOps.
import Prelude.
inductive Nat where
| zero
| succ (value : Nat)
def identity (n : Nat) : Nat := n`);
  expect(module.name).toBe("NatOps");
  expect(module.imports).toEqual(["Prelude"]);
  expect(module.inductives[0].constructors.map(item => item.name)).toEqual(["zero", "succ"]);
  expect(module.definitions[0].name).toBe("identity");
  new MrlKernel([module]);
});

test("MRL kernel normalizes definitions and checks rfl theorems", () => {
  const module = parseKernelModule(`module Eq.
def identity (n : Nat) : Nat := n
theorem identity_zero : Eq (identity zero) zero := by rfl`);
  const kernel = new MrlKernel([module]);
  expect(kernel.hasTheorem("identity_zero")).toBe(true);
});

test("MRL kernel rejects recursive definitions without a structural match", () => {
  const module = parseKernelModule(`module Bad.
def loop (n : Nat) : Nat := loop n`);
  expect(() => new MrlKernel([module])).toThrow(MrlKernelError);
  try { new MrlKernel([module]); } catch (error) { expect((error as MrlKernelError).code).toBe("MRL-KERNEL-TERMINATION"); }
});
