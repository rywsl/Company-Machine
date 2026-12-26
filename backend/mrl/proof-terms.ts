/**
 * MRL proof-term/elaborator Stage 4 vertical slice.
 *
 * Proof terms are checked against the Stage 3 dependent kernel. This module
 * deliberately keeps the proof language explicit and small. It is not a
 * general tactic engine and does not claim Lean4 compatibility.
 */

import { MrlKernelError } from "./errors";
import {
  dependentEqual,
  dependentPrelude,
  inferDependentType,
  normalizeDependent,
  substituteDependent,
  type DTerm,
  type DependentContext,
  type DependentGlobals,
  checkDependentTerm,
  parseDependentTerm,
} from "./dependent";

export type ProofTerm =
  | { kind: "var"; name: string }
  | { kind: "lam"; param: string; paramType: DTerm; body: ProofTerm }
  | { kind: "app"; fn: ProofTerm; arg: ProofTerm }
  | { kind: "rfl" }
  | { kind: "eqRec"; motive: DTerm; equality: ProofTerm; value: ProofTerm };

export type ProofTheorem = { name: string; proposition: DTerm; proof: ProofTerm };
export type ElaboratedProof = { name: string; proposition: DTerm; proof: ProofTerm; proofType: DTerm };

const proofTokens = (source: string): string[] => source
  .replace(/--.*$/gm, "")
  .match(/=>|[A-Za-z_][A-Za-z0-9_.]*|[():,]/g) ?? [];

class ProofParser {
  private index = 0;
  constructor(private readonly tokens: string[]) {}
  private peek(): string | undefined { return this.tokens[this.index]; }
  private take(expected?: string): string {
    const token = this.tokens[this.index++];
    if (!token || expected && token !== expected) proofError("MRL-PROOF-SYNTAX", `expected ${expected ?? "token"}`);
    return token;
  }
  parse(): ProofTerm {
    const result = this.parseApplication();
    if (this.peek()) proofError("MRL-PROOF-SYNTAX", `unexpected token ${this.peek()}`);
    return result;
  }
  private parseApplication(): ProofTerm {
    let result = this.parseAtom();
    while (this.peek() && !["=>", ")", ","].includes(this.peek()!)) {
      result = { kind: "app", fn: result, arg: this.parseAtom() };
    }
    return result;
  }
  private parseAtom(): ProofTerm {
    if (this.peek() === "fun") return this.parseLambda();
    if (this.peek() === "(") { this.take("("); const result = this.parseApplication(); this.take(")"); return result; }
    const name = this.take();
    if (name === "rfl") return { kind: "rfl" };
    return { kind: "var", name };
  }
  private parseLambda(): ProofTerm {
    this.take("fun"); this.take("(");
    const param = this.take(); this.take(":");
    const typeTokens: string[] = [];
    let depth = 0;
    while (this.peek() && (depth > 0 || this.peek() !== ")")) {
      const token = this.take();
      if (token === "(") depth += 1;
      if (token === ")") depth -= 1;
      typeTokens.push(token);
    }
    this.take(")"); this.take("=>");
    if (!typeTokens.length) proofError("MRL-PROOF-SYNTAX", "lambda parameter type is empty");
    return { kind: "lam", param, paramType: parseDependentTerm(typeTokens.join(" ")), body: this.parseApplication() };
  }
}

export function parseProofTerm(source: string): ProofTerm {
  if (!source.trim()) proofError("MRL-PROOF-SYNTAX", "empty proof term");
  return new ProofParser(proofTokens(source)).parse();
}

const proofError = (code: string, message: string): never => {
  throw new MrlKernelError(code, message);
};

const variable = (name: string): DTerm => ({ kind: "var", name });
const sort = (level: 0 | 1): DTerm => ({ kind: "sort", level });

/** Explicit equality type used by `rfl` and `Eq.rec` proof terms. */
export const equalityType: DTerm = {
  kind: "pi", param: "A", paramType: sort(0),
  body: {
    kind: "pi", param: "left", paramType: variable("A"),
    body: {
      kind: "pi", param: "right", paramType: variable("A"), body: sort(0),
    },
  },
};

export const proofPrelude: DependentGlobals = new Map([
  ...dependentPrelude,
  ["Eq", equalityType],
]);

function flattenApplication(term: DTerm): { head: DTerm; args: DTerm[] } {
  const args: DTerm[] = [];
  let current = term;
  while (current.kind === "app") {
    args.unshift(current.arg);
    current = current.fn;
  }
  return { head: current, args };
}

function equalityParts(term: DTerm, globals: DependentGlobals): { type: DTerm; left: DTerm; right: DTerm } | undefined {
  const normalized = normalizeDependent(term);
  const { head, args } = flattenApplication(normalized);
  if (head.kind !== "var" || head.name !== "Eq" || args.length !== 3) return undefined;
  return { type: args[0], left: args[1], right: args[2] };
}

function apply(motive: DTerm, value: DTerm): DTerm {
  return { kind: "app", fn: motive, arg: value };
}

function ensureSortValued(
  term: DTerm,
  context: DependentContext,
  globals: DependentGlobals,
  message: string,
): void {
  const type = normalizeDependent(inferDependentType(term, context, globals));
  if (type.kind !== "sort") return proofError("MRL-PROOF-EQREC", message);
}

function ensureMotiveSortValued(
  motive: DTerm,
  context: DependentContext,
  globals: DependentGlobals,
): void {
  const normalized = normalizeDependent(motive);
  if (normalized.kind !== "lam") return proofError("MRL-PROOF-EQREC", "Eq.rec motive must be a lambda family");
  const bodyType = normalizeDependent(inferDependentType(
    normalized.body,
    new Map([...context, [normalized.param, normalized.paramType]]),
    globals,
  ));
  if (bodyType.kind !== "sort") return proofError("MRL-PROOF-EQREC", "Eq.rec motive must return a Sort-valued family");
}

function inferProofType(
  proof: ProofTerm,
  context: DependentContext,
  globals: DependentGlobals,
  expectedHint?: DTerm,
): DTerm {
  if (proof.kind === "var") {
    const type = context.get(proof.name) ?? globals.get(proof.name);
    if (!type) return proofError("MRL-PROOF-UNBOUND", `unbound proof variable ${proof.name}`);
    return type;
  }
  if (proof.kind === "rfl") {
    if (!expectedHint) return proofError("MRL-PROOF-ELABORATION", "rfl requires an expected equality proposition");
    const equality = equalityParts(expectedHint, globals);
    if (!equality) return proofError("MRL-PROOF-ELABORATION", "rfl requires an expected equality proposition");
    if (!dependentEqual(equality.left, equality.right)) {
      return proofError("MRL-PROOF-RFL", "rfl requires definitionally equal sides of Eq");
    }
    return expectedHint;
  }
  if (proof.kind === "lam") {
    checkDependentTerm(proof.paramType, sort(0), context, globals);
    const expectedBody = inferProofType(
      proof.body,
      new Map([...context, [proof.param, proof.paramType]]),
      globals,
    );
    return { kind: "pi", param: proof.param, paramType: proof.paramType, body: expectedBody };
  }
  if (proof.kind === "app") {
    const fnType = normalizeDependent(inferProofType(proof.fn, context, globals));
    if (fnType.kind !== "pi") return proofError("MRL-PROOF-APPLY", "proof application target is not a Pi type");
    checkProofTerm(proof.arg, fnType.paramType, context, globals);
    return substituteDependent(fnType.body, fnType.param, inferProofType(proof.arg, context, globals, fnType.paramType));
  }
  const equalityTypeTerm = inferProofType(proof.equality, context, globals);
  const equality = equalityParts(equalityTypeTerm, globals);
  if (!equality) return proofError("MRL-PROOF-EQREC", "Eq.rec requires an equality proof");
  ensureSortValued(equality.type, context, globals, "Eq.rec equality carrier must be a type");
  try {
    checkDependentTerm(equality.left, equality.type, context, globals);
    checkDependentTerm(equality.right, equality.type, context, globals);
  } catch (error) {
    if (error instanceof MrlKernelError) {
      return proofError("MRL-PROOF-EQREC", "Eq.rec equality endpoints do not inhabit the carrier");
    }
    throw error;
  }
  const motiveType = normalizeDependent(inferDependentType(proof.motive, context, globals));
  if (motiveType.kind !== "pi") return proofError("MRL-PROOF-EQREC", "Eq.rec motive must be a function over the equality type");
  if (!dependentEqual(motiveType.paramType, equality.type)) {
    return proofError("MRL-PROOF-EQREC", "Eq.rec motive domain does not match the equality type");
  }
  ensureMotiveSortValued(proof.motive, context, globals);
  checkProofTerm(proof.value, apply(proof.motive, equality.left), context, globals);
  return apply(proof.motive, equality.right);
}

export function checkProofTerm(
  proof: ProofTerm,
  expected: DTerm,
  context: DependentContext = new Map(),
  globals: DependentGlobals = proofPrelude,
): void {
  if (proof.kind === "rfl") {
    const actual = inferProofType(proof, context, globals, expected);
    if (!dependentEqual(actual, expected)) return proofError("MRL-PROOF-TYPE", "proof term type does not match the proposition");
    return;
  }
  checkDependentTerm(expected, sort(0), context, globals);
  const actual = inferProofType(proof, context, globals, expected);
  if (!dependentEqual(actual, expected)) return proofError("MRL-PROOF-TYPE", "proof term type does not match the proposition");
}

export function elaborateTheorem(
  theorem: ProofTheorem,
  context: DependentContext = new Map(),
  globals: DependentGlobals = proofPrelude,
): ElaboratedProof {
  checkProofTerm(theorem.proof, theorem.proposition, context, globals);
  return { ...theorem, proofType: theorem.proposition };
}

export class ProofElaborator {
  constructor(readonly globals: DependentGlobals = proofPrelude) {}
  parse(source: string): DTerm { return parseDependentTerm(source); }
  check(proof: ProofTerm, proposition: DTerm, context: DependentContext = new Map()): void {
    checkProofTerm(proof, proposition, context, this.globals);
  }
  theorem(theorem: ProofTheorem, context: DependentContext = new Map()): ElaboratedProof {
    return elaborateTheorem(theorem, context, this.globals);
  }
}
