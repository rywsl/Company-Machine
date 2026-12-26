/**
 * MRL bounded pattern-coverage Stage 7 vertical slice.
 *
 * Coverage is checked for finite constructor declarations, including nested
 * constructor patterns. Recursive declarations are supported only up to the
 * configured depth bound. This is not Lean4's complete pattern compiler or a
 * proof of coverage completeness.
 */

import { MrlKernelError } from "./kernel";

export type CoveragePattern =
  | { kind: "wild" }
  | { kind: "var"; name: string }
  | { kind: "ctor"; name: string; args: CoveragePattern[] };

export type CoverageField = { type?: string };
export type CoverageConstructor = { name: string; fields: CoverageField[] };
export type CoverageDeclaration = { name: string; constructors: CoverageConstructor[] };
export type CoverageCase = { pattern: CoveragePattern; label?: string };
export type CoverageReport = { declaration: string; cases: number; checkedDepth: number };

const fail = (code: string, message: string): never => { throw new MrlKernelError(code, message); };

type WildcardPattern = { kind: "wild" } | { kind: "var"; name: string };

function isWildcard(pattern: CoveragePattern): pattern is WildcardPattern {
  return pattern.kind === "wild" || pattern.kind === "var";
}

function constructorFor(declaration: CoverageDeclaration, name: string): CoverageConstructor {
  const found = declaration.constructors.find(item => item.name === name);
  if (!found) return fail("MRL-COVERAGE-CONSTRUCTOR", `unknown constructor ${name} in ${declaration.name}`);
  return found;
}

function subsumes(prior: CoveragePattern, candidate: CoveragePattern): boolean {
  if (isWildcard(prior)) return true;
  if (prior.kind !== "ctor" || candidate.kind !== "ctor" || prior.name !== candidate.name || prior.args.length !== candidate.args.length) return false;
  return prior.args.every((item, index) => subsumes(item, candidate.args[index]));
}

function matchingBranches(patterns: CoveragePattern[], constructor: CoverageConstructor): CoveragePattern[][] {
  const result: CoveragePattern[][] = [];
  for (const pattern of patterns) {
    if (isWildcard(pattern)) {
      result.push(constructor.fields.map(() => ({ kind: "wild" as const })));
      continue;
    }
    if (pattern.kind === "ctor" && pattern.name === constructor.name) result.push(pattern.args);
  }
  return result;
}

export class PatternCoverageKernel {
  private readonly declarations = new Map<string, CoverageDeclaration>();
  constructor(declarations: CoverageDeclaration[] = [], readonly maxDepth = 8) {
    for (const declaration of declarations) this.add(declaration);
  }

  add(declaration: CoverageDeclaration): void {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(declaration.name) || !declaration.constructors.length) fail("MRL-COVERAGE-DECL", `invalid coverage declaration ${declaration.name}`);
    if (this.declarations.has(declaration.name)) fail("MRL-COVERAGE-DUP", `duplicate coverage declaration ${declaration.name}`);
    const names = new Set<string>();
    for (const constructor of declaration.constructors) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(constructor.name) || names.has(constructor.name)) fail("MRL-COVERAGE-DUP", `duplicate constructor ${constructor.name}`);
      names.add(constructor.name);
    }
    this.declarations.set(declaration.name, declaration);
  }

  check(declarationName: string, cases: CoverageCase[]): CoverageReport {
    const declaration = this.declarations.get(declarationName);
    if (!declaration) return fail("MRL-COVERAGE-DECL", `unknown coverage declaration ${declarationName}`);
    for (let index = 0; index < cases.length; index += 1) {
      const current = cases[index].pattern;
      this.validatePattern(declaration, current, 0);
      if (cases.slice(0, index).some(item => subsumes(item.pattern, current))) fail("MRL-COVERAGE-REDUNDANT", `duplicate or redundant pattern at case ${index + 1}`);
    }
    this.ensureCovered(declaration, cases.map(item => item.pattern), 0);
    return { declaration: declarationName, cases: cases.length, checkedDepth: this.maxDepth };
  }

  private validatePattern(declaration: CoverageDeclaration, pattern: CoveragePattern, depth: number): void {
    if (depth > this.maxDepth) fail("MRL-COVERAGE-DEPTH", `pattern coverage depth exceeds ${this.maxDepth}`);
    if (isWildcard(pattern)) return;
    const constructor = constructorFor(declaration, pattern.name);
    if (pattern.args.length !== constructor.fields.length) fail("MRL-COVERAGE-ARITY", `constructor ${constructor.name} expects ${constructor.fields.length} pattern field(s)`);
    pattern.args.forEach((child, index) => {
      const childType = constructor.fields[index].type;
      if (child.kind === "ctor") {
        if (!childType || !this.declarations.has(childType)) return fail("MRL-COVERAGE-NESTED", `constructor field ${index + 1} of ${constructor.name} is not an inductive declaration`);
        this.validatePattern(this.declarations.get(childType)!, child, depth + 1);
      }
    });
  }

  private ensureCovered(declaration: CoverageDeclaration, patterns: CoveragePattern[], depth: number): void {
    if (depth > this.maxDepth) fail("MRL-COVERAGE-DEPTH", `pattern coverage depth exceeds ${this.maxDepth}`);
    if (patterns.some(isWildcard)) return;
    for (const constructor of declaration.constructors) {
      const branches = matchingBranches(patterns, constructor);
      if (!branches.length) fail("MRL-COVERAGE-NONEXHAUSTIVE", `non-exhaustive coverage: missing pattern for ${constructor.name}`);
      for (let index = 0; index < constructor.fields.length; index += 1) {
        const childType = constructor.fields[index].type;
        if (!childType || !this.declarations.has(childType)) continue;
        this.ensureCovered(this.declarations.get(childType)!, branches.map(item => item[index]), depth + 1);
      }
    }
  }
}

