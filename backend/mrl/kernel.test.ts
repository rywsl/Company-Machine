import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MrlKernel, MrlKernelError, parseKernelModule, resolveKernelModules } from "./kernel";
import { parseDependentTerm } from "./dependent";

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

test("MRL kernel exposes an opt-in dependent proof bridge", () => {
  const kernel = new MrlKernel();
  const proposition = parseDependentTerm("Eq Nat zero zero");
  const result = kernel.checkDependentTheorem({ name: "zero_refl", proposition, proof: { kind: "rfl" } });
  expect(result.proofType).toEqual(proposition);
  expect(() => kernel.checkDependentTheorem({ name: "bad", proposition: parseDependentTerm("Eq Nat zero true"), proof: { kind: "rfl" } })).toThrow(/rfl/);
});

test("MRL kernel checks explicit proof-term source through the bridge", () => {
  const kernel = new MrlKernel();
  const result = kernel.checkDependentTheoremSource("zero_refl", "Eq Nat zero zero", "rfl");
  expect(result.proof.kind).toBe("rfl");
  const proposition = "Pi (p:Eq Nat zero zero) -> Eq Nat zero zero";
  const lambda = kernel.checkDependentTheoremSource("identity_proof", proposition, "fun (p:Eq Nat zero zero) => p");
  expect(lambda.proof.kind).toBe("lam");
  expect(() => kernel.checkDependentTheoremSource("bad", "Eq Nat zero zero", "fun (p:Eq Nat zero zero) => missing")).toThrow(/unbound proof variable/);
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

test("MRL kernel accepts structural recursion with constructor-bound variables", () => {
  const module = parseKernelModule(`module Recursion.
inductive Nat where
| zero
| succ (value : Nat)
def countdown (n : Nat) : Nat := match n with | zero => 0 | succ k => countdown k`);
  expect(() => new MrlKernel([module])).not.toThrow();
});

test("MRL kernel checks callable signatures for valid applications", () => {
  const module = parseKernelModule(`module Calls.
inductive Nat where
| zero
| succ (value : Nat)
def identity (n : Nat) : Nat := n
def identity_zero : Nat := identity zero
def successor_zero : Nat := succ zero`);
  expect(() => new MrlKernel([module])).not.toThrow();
});

test("MRL kernel rejects applying a value as a function and wrong argument types", () => {
  const valueAsFunction = parseKernelModule(`module BadApply.
def bad (n : Nat) : Nat := n n`);
  expect(() => new MrlKernel([valueAsFunction])).toThrow(/not callable/);

  const wrongArgument = parseKernelModule(`module BadArgument.
inductive Nat where
| zero
def identity (n : Nat) : Nat := n
def bad : Nat := identity true`);
  expect(() => new MrlKernel([wrongArgument])).toThrow(/argument 1 has type Bool, expected Nat/);
});

test("MRL kernel type-checks theorem equality sides and decide propositions", () => {
  const accepted = parseKernelModule(`module TheoremTypes.
inductive Nat where
| zero
def identity (n : Nat) : Nat := n
theorem identity_zero : Eq (identity zero) zero := by rfl
theorem truth : true := by decide`);
  expect(() => new MrlKernel([accepted])).not.toThrow();

  const wrongApplication = parseKernelModule(`module BadTheoremApplication.
def identity (n : Nat) : Nat := n
theorem bad : Eq (identity true) true := by rfl`);
  expect(() => new MrlKernel([wrongApplication])).toThrow(/argument 1 has type Bool, expected Nat/);

  const mismatchedSides = parseKernelModule(`module BadTheoremEquality.
inductive Nat where
| zero
theorem bad : Eq zero true := by rfl`);
  expect(() => new MrlKernel([mismatchedSides])).toThrow(/equality sides have types Nat and Bool/);

  const nonBoolDecide = parseKernelModule(`module BadTheoremDecide.
theorem bad : 0 := by decide`);
  expect(() => new MrlKernel([nonBoolDecide])).toThrow(/decide requires a closed boolean proposition/);
});

test("MRL kernel resolver loads imports once in dependency order", async () => {
  const root = await mkdtemp(join(tmpdir(), "mao-mrl-kernel-"));
  try {
    await Bun.write(join(root, "Prelude.mrl"), "module Prelude.\ndef zero : Nat := 0");
    await Bun.write(join(root, "NatOps.mrl"), "module NatOps.\nimport Prelude.\ndef one : Nat := 1");
    const modules = await resolveKernelModules({ root, entries: ["NatOps"] });
    expect(modules.map(item => item.name)).toEqual(["Prelude", "NatOps"]);
    new MrlKernel(modules);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("MRL kernel resolver rejects missing and cyclic imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "mao-mrl-kernel-"));
  try {
    await Bun.write(join(root, "A.mrl"), "module A.\nimport Missing.");
    await expect(resolveKernelModules({ root, entries: ["A"] })).rejects.toMatchObject({ code: "MRL-KERNEL-IMPORT" });
    await Bun.write(join(root, "A.mrl"), "module A.\nimport B.");
    await Bun.write(join(root, "B.mrl"), "module B.\nimport A.");
    await expect(resolveKernelModules({ root, entries: ["A"] })).rejects.toMatchObject({ code: "MRL-KERNEL-IMPORT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("MRL kernel resolver accepts absolute entries, enforces root boundaries and rejects module name conflicts", async () => {
  const base = await mkdtemp(join(tmpdir(), "mao-mrl-kernel-"));
  const root = join(base, "root");
  try {
    await mkdir(root);
    const entry = join(root, "Entry.mrl");
    await Bun.write(entry, "module Entry.\ndef value : Nat := 1");
    expect((await resolveKernelModules({ root, entries: [entry] })).map(item => item.name)).toEqual(["Entry"]);

    const outside = join(base, "outside.mrl");
    await Bun.write(outside, "module Outside.\ndef value : Nat := 1");
    await expect(resolveKernelModules({ root, entries: [outside] })).rejects.toMatchObject({ code: "MRL-KERNEL-IMPORT" });

    await Bun.write(join(root, "First.mrl"), "module Collision.\ndef first : Nat := 1");
    await Bun.write(join(root, "Second.mrl"), "module Collision.\ndef second : Nat := 2");
    await expect(resolveKernelModules({ root, entries: ["First", "Second"] })).rejects.toMatchObject({ code: "MRL-KERNEL-DUP" });
  } finally { await rm(base, { recursive: true, force: true }); }
});
