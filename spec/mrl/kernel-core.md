# MRL Kernel Core

This document defines the first executable kernel boundary for the MRL
formalization track. It is intentionally smaller than Lean4 and is used to
prove that MRL declarations have a deterministic checked representation before
they are admitted to MAO policy evaluation.

The Bun implementation is `backend/mrl/kernel.ts` and the CLI entry is
`mrl kernel FILE... --json`.

## Supported declarations

- `module Name`
- `import Name`
- persistent directory resolution by module name with dependency ordering and
  cycle detection (`--root DIR` on the CLI)
- `inductive Name where` followed by constructor rows
- typed `def` declarations
- `theorem` declarations with `by rfl` proof checking
- closed boolean propositions reserved for `by decide`

Definitions are normalized by unfolding checked definitions. Recursive
definitions must expose a structural `match` over their first parameter. A
definition that cannot satisfy this boundary is rejected with
`MRL-KERNEL-TERMINATION`.

## Current boundary

This core does not claim Lean4 compatibility. Persistent module resolution,
dependent typing and explicit proof terms are implemented as bounded Stage 2,
Stage 3 and Stage 4 vertical slices. Implicit arguments, type classes, tactics,
general theorem induction, complete termination and coverage inference,
inductive elimination and soundness/completeness proofs remain future stages.
The existing rule MRL runtime remains the production compatibility path until
the remaining stages are implemented and proven against the MAO policy corpus.

## Stage 3 dependent-type vertical slice

`backend/mrl/dependent.ts` provides an isolated executable dependent lambda
calculus slice. It supports `Type0` and `Type1`, dependent `Pi` types,
annotated `fun` terms, applications, type inference, beta normalization and
capture-avoiding substitution. The exported `DependentKernel` is intentionally
small and deterministic. It does not claim complete Lean4 elaboration,
universes, inductive elimination, tactics or proof automation.

## Stage 4 proof-term elaborator vertical slice

`backend/mrl/proof-terms.ts` checks an explicit proof-term AST against the
Stage 3 kernel. It supports proof variables, lambda and application terms,
definitionally checked `rfl`, and a restricted `Eq.rec` transport term. The
`ProofElaborator` and `elaborateTheorem` APIs return a checked theorem record
or a stable `MRL-PROOF-*` diagnostic. This is an executable proof-term slice,
not a complete elaborator, tactic framework, inductive theorem prover or claim
of Lean4 compatibility.

## Stage 5 inductive data and eliminator vertical slice

`backend/mrl/inductive.ts` adds finite inductive declarations, constructor
checking, exact constructor coverage and a restricted eliminator/proof-term
surface. The built-in `Nat` and `Bool` declarations cover recursive and
nullary constructors. `InductiveKernel.eliminate` checks all branches before
normalizing a constructor case. General dependent pattern elaboration,
recursive induction hypotheses and Lean4's full recursor generation remain
future work.
