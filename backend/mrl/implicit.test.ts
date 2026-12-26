import { expect, test } from "bun:test";
import { MrlKernelError } from "./kernel";
import { parseDependentTerm } from "./dependent";
import {
  ImplicitElaborator,
  type ImplicitDeclaration,
  type TypeClassInstance,
} from "./implicit";

function errorCode(run: () => unknown): string {
  try { run(); } catch (error) { return error instanceof MrlKernelError ? error.code : "unexpected"; }
  return "none";
}

const identity: ImplicitDeclaration = {
  name: "identity",
  params: [
    { name: "A", type: parseDependentTerm("Type0"), implicit: true },
    { name: "x", type: { kind: "var", name: "A" } },
  ],
  result: { kind: "var", name: "A" },
};

test("Stage 6 infers ordinary implicit parameters from explicit arguments", () => {
  const elaborator = new ImplicitElaborator({ declarations: [identity] });
  const call = elaborator.elaborate("identity zero");
  expect(call.type).toEqual({ kind: "var", name: "Nat" });
  expect(call.arguments.map(argument => [argument.parameter, argument.inferred])).toEqual([["A", true], ["x", false]]);
  expect(call.term).toEqual({
    kind: "app",
    fn: { kind: "app", fn: { kind: "var", name: "identity" }, arg: { kind: "var", name: "Nat" } },
    arg: { kind: "var", name: "zero" },
  });
});

test("Stage 6 can infer an implicit parameter from an expected result", () => {
  const elaborator = new ImplicitElaborator({ declarations: [identity] });
  const call = elaborator.elaborateCall("identity", [{ kind: "var", name: "zero" }], parseDependentTerm("Nat"));
  expect(call.type).toEqual({ kind: "var", name: "Nat" });
});

test("Stage 6 resolves a unique type-class instance after ordinary inference", () => {
  const instance: TypeClassInstance = {
    name: "natDefault",
    className: "Default",
    target: { kind: "var", name: "Nat" },
    value: { kind: "var", name: "zero" },
  };
  const declaration: ImplicitDeclaration = {
    name: "withDefault",
    params: [
      { name: "A", type: parseDependentTerm("Type0"), implicit: true },
      { name: "default", type: { kind: "var", name: "A" }, instanceOf: "Default" },
      { name: "x", type: { kind: "var", name: "A" } },
    ],
    result: { kind: "var", name: "A" },
  };
  const elaborator = new ImplicitElaborator({ declarations: [declaration], classes: [{ name: "Default" }], instances: [instance] });
  const call = elaborator.elaborate("withDefault zero");
  expect(call.arguments.map(argument => [argument.parameter, argument.instance])).toEqual([["A", false], ["default", true], ["x", false]]);
  expect(call.arguments[1].term).toEqual({ kind: "var", name: "zero" });
});

test("Stage 6 reports stable missing and ambiguous instance diagnostics", () => {
  const declaration: ImplicitDeclaration = {
    name: "needsDefault",
    params: [
      { name: "A", type: parseDependentTerm("Type0"), implicit: true },
      { name: "default", type: { kind: "var", name: "A" }, instanceOf: "Default" },
      { name: "x", type: { kind: "var", name: "A" } },
    ],
    result: { kind: "var", name: "A" },
  };
  const missing = new ImplicitElaborator({ declarations: [declaration], classes: [{ name: "Default" }] });
  expect(errorCode(() => missing.elaborate("needsDefault zero"))).toBe("MRL-ELAB-MISSING-INSTANCE");

  const instances: TypeClassInstance[] = [
    { name: "first", className: "Default", target: { kind: "var", name: "Nat" }, value: { kind: "var", name: "zero" } },
    { name: "second", className: "Default", target: { kind: "var", name: "Nat" }, value: { kind: "var", name: "zero" } },
  ];
  const ambiguous = new ImplicitElaborator({ declarations: [declaration], classes: [{ name: "Default" }], instances });
  expect(errorCode(() => ambiguous.elaborate("needsDefault zero"))).toBe("MRL-ELAB-AMBIGUOUS-INSTANCE");
});

test("Stage 6 rejects unsolved and arity errors", () => {
  const elaborator = new ImplicitElaborator({ declarations: [identity] });
  expect(errorCode(() => elaborator.elaborateCall("identity", []))).toBe("MRL-ELAB-ARITY");
  expect(() => elaborator.elaborateCall("identity", [{ kind: "var", name: "missing" }])).toThrow(/unbound name missing/);
});
