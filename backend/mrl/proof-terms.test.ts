import { expect, test } from "bun:test";
import { parseDependentTerm } from "./dependent";
import { elaborateTheorem, ProofElaborator, type ProofTerm } from "./proof-terms";

const term = (source: string) => parseDependentTerm(source);

test("proof elaborator accepts rfl for an explicit equality proposition", () => {
  const theorem = elaborateTheorem({
    name: "zero_refl",
    proposition: term("Eq Nat zero zero"),
    proof: { kind: "rfl" },
  });
  expect(theorem.proofType).toEqual(theorem.proposition);
});

test("proof elaborator checks lambda and application terms against Pi propositions", () => {
  const proposition = term("Pi (p:Eq Nat zero zero) -> Eq Nat zero zero");
  const proof: ProofTerm = { kind: "lam", param: "p", paramType: term("Eq Nat zero zero"), body: { kind: "var", name: "p" } };
  const elaborator = new ProofElaborator();
  elaborator.check(proof, proposition);
  elaborator.check({ kind: "app", fn: proof, arg: { kind: "rfl" } }, term("Eq Nat zero zero"));
});

test("proof elaborator supports a restricted Eq.rec term", () => {
  const proposition = term("Nat");
  const context = new Map([["h", term("Eq Nat zero zero")]]);
  const proof: ProofTerm = {
    kind: "eqRec",
    motive: term("fun (n:Nat) => Nat"),
    equality: { kind: "var", name: "h" },
    value: { kind: "var", name: "zero" },
  };
  new ProofElaborator().check(proof, proposition, context);
});

test("Eq.rec requires a Sort-valued motive", () => {
  const context = new Map([["h", term("Eq Nat zero zero")]]);
  const proof: ProofTerm = {
    kind: "eqRec",
    motive: term("fun (n:Nat) => zero"),
    equality: { kind: "var", name: "h" },
    value: { kind: "var", name: "zero" },
  };
  expect(() => new ProofElaborator().check(proof, term("Nat"), context)).toThrow(/Sort-valued family/);
});

test("Eq.rec rejects equality proofs whose endpoints do not inhabit the carrier", () => {
  const context = new Map([["h", term("Eq Nat zero true")]]);
  const proof: ProofTerm = {
    kind: "eqRec",
    motive: term("fun (n:Nat) => Nat"),
    equality: { kind: "var", name: "h" },
    value: { kind: "var", name: "zero" },
  };
  expect(() => new ProofElaborator().check(proof, term("Nat"), context)).toThrow(/endpoints do not inhabit/);
});

test("proof elaborator reports proof-specific failures", () => {
  const elaborator = new ProofElaborator();
  expect(() => elaborator.check({ kind: "rfl" }, term("Eq Nat zero true"))).toThrow(/rfl/);
  expect(() => elaborator.check({ kind: "var", name: "missing" }, term("Nat"))).toThrow(/unbound proof variable/);
  expect(() => elaborator.check({ kind: "rfl" }, term("Nat"))).toThrow(/equality proposition/);
});
