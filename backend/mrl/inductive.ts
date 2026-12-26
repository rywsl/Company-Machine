/**
 * MRL inductive data and eliminator Stage 5 vertical slice.
 *
 * This module is intentionally isolated from the Stage 3 lambda calculus. It
 * adds checked finite inductive declarations, constructor application and a
 * total constructor eliminator. The eliminator is proof-term friendly and
 * deterministic, but this slice does not claim general Lean induction or
 * dependent pattern elaboration.
 */

import { MrlKernelError } from "./kernel";
import { dependentEqual, normalizeDependent, type DTerm } from "./dependent";

export type InductiveField = { name?: string; type: DTerm };
export type InductiveConstructor = { name: string; fields: InductiveField[] };
export type InductiveDeclaration = { name: string; constructors: InductiveConstructor[] };

export type InductiveTerm =
  | { kind: "var"; name: string }
  | { kind: "ctor"; name: string; args: InductiveTerm[] }
  | { kind: "match"; scrutinee: InductiveTerm; cases: InductiveCase[] }
  | { kind: "induction"; value: InductiveTerm; cases: InductiveCase[] };

export type InductivePattern = { constructor: string; binders: string[] };
export type InductiveCase = { pattern: InductivePattern; body: InductiveTerm };
export type InductiveContext = ReadonlyMap<string, DTerm>;

const error = (code: string, message: string): never => {
  throw new MrlKernelError(code, message);
};
const variable = (name: string): DTerm => ({ kind: "var", name });
const sort = (level: 0 | 1): DTerm => ({ kind: "sort", level });

export const natDeclaration: InductiveDeclaration = {
  name: "Nat",
  constructors: [
    { name: "zero", fields: [] },
    { name: "succ", fields: [{ name: "value", type: variable("Nat") }] },
  ],
};

export const boolDeclaration: InductiveDeclaration = {
  name: "Bool",
  constructors: [
    { name: "true", fields: [] },
    { name: "false", fields: [] },
  ],
};

function substituteType(type: DTerm, bindings: Map<string, InductiveTerm>): DTerm {
  if (type.kind === "var") {
    const value = bindings.get(type.name);
    if (!value) return type;
    return value.kind === "var" ? variable(value.name) : type;
  }
  if (type.kind === "app") return { kind: "app", fn: substituteType(type.fn, bindings), arg: substituteType(type.arg, bindings) };
  if (type.kind === "ann") return { kind: "ann", term: substituteType(type.term, bindings), type: substituteType(type.type, bindings) };
  if (type.kind === "pi" || type.kind === "lam") {
    if (bindings.has(type.param)) return type;
    return { ...type, paramType: substituteType(type.paramType, bindings), body: substituteType(type.body, bindings) };
  }
  return type;
}

function substituteTerm(term: InductiveTerm, bindings: Map<string, InductiveTerm>): InductiveTerm {
  if (term.kind === "var") return bindings.get(term.name) ?? term;
  if (term.kind === "ctor") return { kind: "ctor", name: term.name, args: term.args.map(arg => substituteTerm(arg, bindings)) };
  const cases = term.cases.map(item => {
    const scoped = new Map(bindings);
    for (const binder of item.pattern.binders) scoped.delete(binder);
    return { ...item, body: substituteTerm(item.body, scoped) };
  });
  const scrutinee = term.kind === "match" ? term.scrutinee : term.value;
  const value = substituteTerm(scrutinee, bindings);
  return term.kind === "match" ? { kind: "match", scrutinee: value, cases } : { kind: "induction", value, cases };
}

export class InductiveKernel {
  private readonly declarations = new Map<string, InductiveDeclaration>();
  private readonly constructors = new Map<string, { declaration: InductiveDeclaration; constructor: InductiveConstructor }>();

  constructor(declarations: InductiveDeclaration[] = [natDeclaration, boolDeclaration]) {
    for (const declaration of declarations) this.add(declaration);
  }

  add(declaration: InductiveDeclaration): void {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(declaration.name) || !declaration.constructors.length) {
      error("MRL-IND-DECL", `invalid inductive declaration ${declaration.name}`);
    }
    if (this.declarations.has(declaration.name)) error("MRL-IND-DUP", `duplicate inductive ${declaration.name}`);
    const names = new Set<string>();
    for (const item of declaration.constructors) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name) || names.has(item.name) || this.constructors.has(item.name)) {
        error("MRL-IND-DUP", `duplicate constructor ${item.name}`);
      }
      names.add(item.name);
      for (const field of item.fields) this.validateField(field, declaration.name);
    }
    this.declarations.set(declaration.name, declaration);
    for (const item of declaration.constructors) this.constructors.set(item.name, { declaration, constructor: item });
  }

  private validateField(field: InductiveField, owner: string): void {
    const normalized = normalizeDependent(field.type);
    if (normalized.kind === "sort" && normalized.level > 1) error("MRL-IND-FIELD", `field of ${owner} has an unsupported universe`);
  }

  declaration(name: string): InductiveDeclaration | undefined { return this.declarations.get(name); }

  infer(term: InductiveTerm, context: InductiveContext = new Map()): DTerm {
    if (term.kind === "var") {
      const type = context.get(term.name);
      if (!type) return error("MRL-IND-UNBOUND", `unbound inductive term ${term.name}`);
      return type;
    }
    if (term.kind === "ctor") {
      const info = this.constructors.get(term.name);
      if (!info) return error("MRL-IND-CONSTRUCTOR", `unknown constructor ${term.name}`);
      if (term.args.length !== info.constructor.fields.length) error("MRL-IND-ARITY", `constructor ${term.name} expects ${info.constructor.fields.length} field(s)`);
      for (let index = 0; index < term.args.length; index += 1) {
        const actual = this.infer(term.args[index], context);
        const expected = info.constructor.fields[index].type;
        if (!dependentEqual(actual, expected)) error("MRL-IND-TYPE", `constructor ${term.name} field ${index + 1} has the wrong type`);
      }
      return variable(info.declaration.name);
    }
    const scrutinee = term.kind === "match" ? term.scrutinee : term.value;
    const scrutineeType = normalizeDependent(this.infer(scrutinee, context));
    if (scrutineeType.kind !== "var") return error("MRL-IND-SCRUTINEE", "inductive eliminator requires an inductive value");
    const declaration = this.declarations.get(scrutineeType.name);
    if (!declaration) return error("MRL-IND-SCRUTINEE", `unknown inductive type ${scrutineeType.name}`);
    this.checkCoverage(declaration, term.cases);
    let branchType: DTerm | undefined;
    for (const item of term.cases) {
      const constructor = declaration.constructors.find(candidate => candidate.name === item.pattern.constructor)!;
      if (item.pattern.binders.length !== constructor.fields.length) error("MRL-IND-PATTERN", `constructor ${constructor.name} binder count does not match its fields`);
      const branchContext = new Map(context);
      constructor.fields.forEach((field, index) => branchContext.set(item.pattern.binders[index], field.type));
      const current = this.infer(item.body, branchContext);
      if (!branchType) branchType = current;
      else if (!dependentEqual(branchType, current)) error("MRL-IND-BRANCH", "inductive branches have different types");
    }
    return branchType!;
  }

  check(term: InductiveTerm, expected: DTerm, context: InductiveContext = new Map()): void {
    const actual = this.infer(term, context);
    if (!dependentEqual(actual, expected)) error("MRL-IND-TYPE", "inductive term type does not match the expected type");
  }

  normalize(term: InductiveTerm, fuel = 1000): InductiveTerm {
    if (fuel <= 0) error("MRL-IND-FUEL", "inductive normalization fuel exhausted");
    if (term.kind === "var") return term;
    if (term.kind === "ctor") return { kind: "ctor", name: term.name, args: term.args.map(arg => this.normalize(arg, fuel - 1)) };
    const scrutinee = this.normalize(term.kind === "match" ? term.scrutinee : term.value, fuel - 1);
    if (scrutinee.kind !== "ctor") return term.kind === "match" ? { ...term, scrutinee } : { ...term, value: scrutinee };
    const branch = term.cases.find(item => item.pattern.constructor === scrutinee.name);
    if (!branch) return error("MRL-IND-COVERAGE", `missing eliminator branch for ${scrutinee.name}`);
    const bindings = new Map<string, InductiveTerm>();
    branch.pattern.binders.forEach((name, index) => bindings.set(name, scrutinee.args[index]));
    return this.normalize(substituteTerm(branch.body, bindings), fuel - 1);
  }

  eliminate(value: InductiveTerm, cases: InductiveCase[], context: InductiveContext = new Map()): InductiveTerm {
    const term: InductiveTerm = { kind: "induction", value, cases };
    this.infer(term, context);
    return this.normalize(term);
  }

  private checkCoverage(declaration: InductiveDeclaration, cases: InductiveCase[]): void {
    const expected = new Set(declaration.constructors.map(item => item.name));
    const seen = new Set<string>();
    for (const item of cases) {
      if (!expected.has(item.pattern.constructor)) error("MRL-IND-PATTERN", `constructor ${item.pattern.constructor} is not part of ${declaration.name}`);
      if (seen.has(item.pattern.constructor)) error("MRL-IND-COVERAGE", `duplicate eliminator branch for ${item.pattern.constructor}`);
      seen.add(item.pattern.constructor);
    }
    if (seen.size !== expected.size) error("MRL-IND-COVERAGE", `non-exhaustive eliminator for ${declaration.name}`);
  }
}

