/**
 * MRL dependent-kernel Stage 3 vertical slice.
 *
 * This module is deliberately isolated from the Stage 1 surface parser. It
 * provides a small, executable dependent lambda calculus with Universe 0/1,
 * Pi types, annotated lambdas, application, type inference and beta reduction.
 * It is a proof-kernel slice, not a claim of Lean4 compatibility.
 */

import { MrlKernelError } from "./errors";

export type DTerm =
  | { kind: "var"; name: string }
  | { kind: "sort"; level: number }
  | { kind: "pi"; param: string; paramType: DTerm; body: DTerm }
  | { kind: "lam"; param: string; paramType: DTerm; body: DTerm }
  | { kind: "app"; fn: DTerm; arg: DTerm }
  | { kind: "ann"; term: DTerm; type: DTerm };

export type DependentContext = ReadonlyMap<string, DTerm>;
export type DependentGlobals = ReadonlyMap<string, DTerm>;

const depError = (code: string, message: string): never => {
  throw new MrlKernelError(code, message);
};

const sort = (level: number): DTerm => ({ kind: "sort", level });
const variable = (name: string): DTerm => ({ kind: "var", name });

export const dependentPrelude: DependentGlobals = new Map<string, DTerm>([
  ["Nat", sort(0)],
  ["Bool", sort(0)],
  ["zero", variable("Nat")],
  ["true", variable("Bool")],
  ["false", variable("Bool")],
]);

const tokens = (source: string): string[] => source
  .replace(/--.*$/gm, "")
  .match(/=>|->|[A-Za-z_][A-Za-z0-9_]*|[():,]/g) ?? [];

class Parser {
  private index = 0;
  constructor(private readonly input: string[]) {}
  peek(): string | undefined { return this.input[this.index]; }
  take(expected?: string): string {
    const token = this.input[this.index++];
    if (!token || expected && token !== expected) depError("MRL-DEP-SYNTAX", `expected ${expected ?? "token"}`);
    return token;
  }
  parse(): DTerm {
    const value = this.parseArrow();
    if (this.peek()) depError("MRL-DEP-SYNTAX", `unexpected token ${this.peek()}`);
    return value;
  }
  private parseArrow(): DTerm {
    if (this.peek() === "Pi") {
      this.take("Pi");
      this.take("(");
      const param = this.take();
      this.take(":");
      const domain = this.parseArrow();
      this.take(")");
      this.take("->");
      return { kind: "pi", param, paramType: domain, body: this.parseArrow() };
    }
    const left = this.parseLambda();
    if (this.peek() === "->") {
      this.take("->");
      return { kind: "pi", param: "_", paramType: left, body: this.parseArrow() };
    }
    return left;
  }
  private parseLambda(): DTerm {
    if (this.peek() !== "fun") return this.parseApplication();
    this.take("fun");
    this.take("(");
    const param = this.take();
    this.take(":");
    const paramType = this.parseArrow();
    this.take(")");
    this.take("=>");
    return { kind: "lam", param, paramType, body: this.parseArrow() };
  }
  private parseApplication(): DTerm {
    let value = this.parseAtom();
    while (this.peek() && ![",", ")", "->", "=>"].includes(this.peek()!)) value = { kind: "app", fn: value, arg: this.parseAtom() };
    return value;
  }
  private parseAtom(): DTerm {
    const token = this.take();
    if (token === "(") {
      const value = this.parseArrow();
      this.take(")");
      return value;
    }
    if (token === "Type0" || token === "Type") return sort(0);
    if (/^Type[0-9]+$/.test(token)) return sort(Number(token.slice(4)));
    return variable(token);
  }
}

export function parseDependentTerm(source: string): DTerm {
  if (!source.trim()) depError("MRL-DEP-SYNTAX", "empty dependent term");
  return new Parser(tokens(source)).parse();
}

function freeNames(term: DTerm, out = new Set<string>()): Set<string> {
  if (term.kind === "var") out.add(term.name);
  else if (term.kind === "pi" || term.kind === "lam") { freeNames(term.paramType, out); freeNames(term.body, out); out.delete(term.param); }
  else if (term.kind === "app") { freeNames(term.fn, out); freeNames(term.arg, out); }
  else if (term.kind === "ann") { freeNames(term.term, out); freeNames(term.type, out); }
  return out;
}

function freshName(base: string, avoid: Set<string>): string {
  if (!avoid.has(base)) return base;
  for (let index = 1; ; index++) {
    const candidate = `${base}_${index}`;
    if (!avoid.has(candidate)) return candidate;
  }
}

function renameBound(term: DTerm, from: string, to: string): DTerm {
  if (term.kind === "var") return term.name === from ? variable(to) : term;
  if (term.kind === "app") return { kind: "app", fn: renameBound(term.fn, from, to), arg: renameBound(term.arg, from, to) };
  if (term.kind === "ann") return { kind: "ann", term: renameBound(term.term, from, to), type: renameBound(term.type, from, to) };
  if (term.kind === "pi" || term.kind === "lam") {
    if (term.param === from) return term;
    return { ...term, paramType: renameBound(term.paramType, from, to), body: renameBound(term.body, from, to) };
  }
  return term;
}

export function substituteDependent(term: DTerm, name: string, value: DTerm): DTerm {
  if (term.kind === "var") return term.name === name ? value : term;
  if (term.kind === "sort") return term;
  if (term.kind === "app") return { kind: "app", fn: substituteDependent(term.fn, name, value), arg: substituteDependent(term.arg, name, value) };
  if (term.kind === "ann") return { kind: "ann", term: substituteDependent(term.term, name, value), type: substituteDependent(term.type, name, value) };
  if (term.param === name) return term;
  const names = freeNames(value);
  if (names.has(term.param)) {
    const replacement = freshName(term.param, new Set([...names, ...freeNames(term.body), name]));
    return { ...term, param: replacement, paramType: substituteDependent(term.paramType, name, value), body: substituteDependent(renameBound(term.body, term.param, replacement), name, value) };
  }
  return { ...term, paramType: substituteDependent(term.paramType, name, value), body: substituteDependent(term.body, name, value) };
}

export function normalizeDependent(term: DTerm, fuel = 1000): DTerm {
  if (fuel <= 0) depError("MRL-DEP-FUEL", "dependent normalization fuel exhausted");
  if (term.kind === "app") {
    const fn = normalizeDependent(term.fn, fuel - 1);
    const arg = normalizeDependent(term.arg, fuel - 1);
    if (fn.kind === "lam") return normalizeDependent(substituteDependent(fn.body, fn.param, arg), fuel - 1);
    return { kind: "app", fn, arg };
  }
  if (term.kind === "pi") return { kind: "pi", param: term.param, paramType: normalizeDependent(term.paramType, fuel - 1), body: normalizeDependent(term.body, fuel - 1) };
  if (term.kind === "lam") return { kind: "lam", param: term.param, paramType: normalizeDependent(term.paramType, fuel - 1), body: normalizeDependent(term.body, fuel - 1) };
  if (term.kind === "ann") return normalizeDependent(term.term, fuel - 1);
  return term;
}

/** Definitional equality includes alpha-equivalence of bound variables. */
function alphaEqual(left: DTerm, right: DTerm, leftToRight = new Map<string, string>(), rightToLeft = new Map<string, string>()): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "var" && right.kind === "var") {
    const mapped = leftToRight.get(left.name);
    const reverse = rightToLeft.get(right.name);
    return mapped !== undefined || reverse !== undefined
      ? mapped === right.name && reverse === left.name
      : left.name === right.name;
  }
  if (left.kind === "sort" && right.kind === "sort") return left.level === right.level;
  if (left.kind === "app" && right.kind === "app") {
    return alphaEqual(left.fn, right.fn, leftToRight, rightToLeft)
      && alphaEqual(left.arg, right.arg, leftToRight, rightToLeft);
  }
  if (left.kind === "ann" && right.kind === "ann") {
    return alphaEqual(left.term, right.term, leftToRight, rightToLeft)
      && alphaEqual(left.type, right.type, leftToRight, rightToLeft);
  }
  if ((left.kind === "pi" || left.kind === "lam") && (right.kind === "pi" || right.kind === "lam")) {
    if (!alphaEqual(left.paramType, right.paramType, leftToRight, rightToLeft)) return false;
    const nextLeftToRight = new Map(leftToRight); const nextRightToLeft = new Map(rightToLeft);
    nextLeftToRight.set(left.param, right.param); nextRightToLeft.set(right.param, left.param);
    return alphaEqual(left.body, right.body, nextLeftToRight, nextRightToLeft);
  }
  return false;
}

export function dependentEqual(left: DTerm, right: DTerm): boolean {
  return alphaEqual(normalizeDependent(left), normalizeDependent(right));
}

function typeLevel(term: DTerm, context: DependentContext, globals: DependentGlobals): number {
  const inferred = inferDependentType(term, context, globals);
  const normalized = normalizeDependent(inferred);
  if (normalized.kind !== "sort") return depError("MRL-DEP-TYPE", "expected a universe-valued type");
  return normalized.level;
}

export function inferDependentType(term: DTerm, context: DependentContext = new Map(), globals: DependentGlobals = dependentPrelude): DTerm {
  if (term.kind === "sort") {
    if (!Number.isSafeInteger(term.level) || term.level < 0 || term.level >= Number.MAX_SAFE_INTEGER) return depError("MRL-DEP-UNIVERSE", "universe level must be a non-negative safe integer");
    return sort(term.level + 1);
  }
  if (term.kind === "var") {
    const found = context.get(term.name) ?? globals.get(term.name);
    if (!found) return depError("MRL-DEP-UNBOUND", `unbound name ${term.name}`);
    return found;
  }
  if (term.kind === "ann") {
    typeLevel(term.type, context, globals);
    checkDependentTerm(term.term, term.type, context, globals);
    return term.type;
  }
  if (term.kind === "pi") {
    const domainLevel = typeLevel(term.paramType, context, globals);
    const bodyLevel = typeLevel(term.body, new Map([...context, [term.param, term.paramType]]), globals);
    return sort(Math.max(domainLevel, bodyLevel));
  }
  if (term.kind === "lam") {
    typeLevel(term.paramType, context, globals);
    const bodyType = inferDependentType(term.body, new Map([...context, [term.param, term.paramType]]), globals);
    return { kind: "pi", param: term.param, paramType: term.paramType, body: bodyType };
  }
  const fnType = normalizeDependent(inferDependentType(term.fn, context, globals));
  if (fnType.kind !== "pi") return depError("MRL-DEP-APPLY", "application target is not a Pi type");
  checkDependentTerm(term.arg, fnType.paramType, context, globals);
  return substituteDependent(fnType.body, fnType.param, term.arg);
}

export function checkDependentTerm(term: DTerm, expected: DTerm, context: DependentContext = new Map(), globals: DependentGlobals = dependentPrelude): void {
  typeLevel(expected, context, globals);
  const actual = inferDependentType(term, context, globals);
  if (!dependentEqual(actual, expected)) depError("MRL-DEP-TYPE", "term type does not match expected type");
}

export class DependentKernel {
  constructor(readonly globals: DependentGlobals = dependentPrelude) {}
  parse(source: string): DTerm { return parseDependentTerm(source); }
  infer(term: DTerm): DTerm { return inferDependentType(term, new Map(), this.globals); }
  check(term: DTerm, expected: DTerm): void { checkDependentTerm(term, expected, new Map(), this.globals); }
  normalize(term: DTerm): DTerm { return normalizeDependent(term); }
}
