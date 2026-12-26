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

Definition bodies now use restricted type inference for variables, literals,
constructors, applications, and match branches. Callable definitions and
constructors expose their parameter signatures, so applying a value as a
function or passing a mismatched argument is rejected with a kernel type or
application diagnostic.

Theorem propositions use the same restricted inference for equality sides and
closed `by decide` booleans. `rfl` is admitted only after both equality sides
have the same inferred type and normalize definitionally equal.

## Current boundary

This core does not claim Lean4 compatibility. Persistent module resolution,
dependent typing, explicit proof terms, inductive elimination, and implicit
argument/type-class resolution are implemented as bounded Stage 2 through
Stage 6 vertical slices. Tactics, general theorem induction, complete
termination and coverage inference, and soundness/completeness proofs remain
future stages.
The existing rule MRL runtime remains the production compatibility path until
the remaining stages are implemented and proven against the MAO policy corpus.

## Stage 3 dependent-type vertical slice

`backend/mrl/dependent.ts` provides an isolated executable dependent lambda
calculus slice. It supports finite numeric universe levels (`Type0`, `Type1`,
and higher `TypeN` names), dependent `Pi` types whose level is the maximum of
their domain and body levels, annotated `fun` terms, applications, type
inference, beta normalization and capture-avoiding substitution. Universe
levels must be non-negative safe integers. The exported `DependentKernel` is
intentionally small and deterministic. It does not claim complete Lean4
universe constraints, elaboration, inductive elimination, tactics or proof
automation.

Definitional equality is alpha-aware for `Pi` and `fun` binders. Bound source
names may differ without changing a term, while free names remain nominal.

## Stage 4 proof-term elaborator vertical slice

`backend/mrl/proof-terms.ts` checks an explicit proof-term AST against the
Stage 3 kernel. It supports proof variables, lambda and application terms,
definitionally checked `rfl`, and a restricted `Eq.rec` transport term. `Eq.rec`
checks that the equality endpoints inhabit the carrier and that its motive is a
Sort-valued family over that carrier. The
`ProofElaborator` and `elaborateTheorem` APIs return a checked theorem record
or a stable `MRL-PROOF-*` diagnostic. This is an executable proof-term slice,
not a complete elaborator, tactic framework, inductive theorem prover or claim
of Lean4 compatibility.

The main kernel exposes `MrlKernel.checkDependentTheorem` as an explicit,
opt-in bridge to this proof-term checker. The bridge accepts the dependent AST
directly and returns the elaborated proof record. It does not translate legacy
`KernelModule` terms, merge the two environments, or imply that theorem
admission through the legacy `by rfl` surface has become dependent elaboration.
`MrlKernel.checkDependentTheoremSource` adds a deliberately small text surface
for `rfl`, proof variables, lambda terms and applications. Its syntax is only a
bridge convenience and is not the legacy MRL parser or a complete Lean parser.

## Stage 5 inductive data and eliminator vertical slice

`backend/mrl/inductive.ts` adds finite inductive declarations, constructor
checking, exact constructor coverage and a restricted eliminator/proof-term
surface. The built-in `Nat` and `Bool` declarations cover recursive and
nullary constructors. `InductiveKernel.eliminate` checks all branches before
normalizing a constructor case. An induction branch may additionally name
one hypothesis for each direct recursive constructor field through
`inductionBinders`. The non-recursive branch establishes the non-dependent
result type, and constructor-valued induction recursively normalizes each
direct recursive field before substituting its hypothesis.

Field declarations are checked as universe-valued dependent terms. Unknown
type references, malformed terms and values that are not types fail with
`MRL-IND-FIELD`. `match` and `induction` adapt their constructor rows to the
Stage 7 bounded pattern checker, including optional `subpatterns` for nested
constructor coverage.

This remains a bounded first-order slice. Dependent motives, nested recursive
elimination, termination proofs, and Lean4's full recursor generation remain
future work. Declaration admission now includes the bounded positivity check
described in Stage 9 below.

## Stage 6 universe arithmetic slice

`backend/mrl/universe.ts` provides explicit universe expressions with zero,
successor, named parameters and finite `max` forms. It normalizes nested maxima,
resolves a supplied parameter context, renders stable text, and checks the
cumulative `level <= level` relation. This gives later elaboration a checked
universe constraint representation. It is an arithmetic and ordering slice,
not a complete Lean4 universe-polymorphic elaborator or a soundness proof for
the whole MRL language.

## Stage 6 implicit arguments and type-class resolution

`backend/mrl/implicit.ts` adds a checked declaration environment with ordinary
implicit parameters and instance parameters. Explicit arguments constrain
omitted parameters through first-order unification, and an expected result type
may provide the remaining constraint. Type-class instances are selected by
class, target type, and deterministic priority. Missing and equal-priority
ambiguous candidates report `MRL-ELAB-MISSING-INSTANCE` and
`MRL-ELAB-AMBIGUOUS-INSTANCE`.

The slice intentionally excludes full Lean elaboration. It has no higher-order
unification, coercion search, local instance scopes, out-parameters, tactic
framework, or proof-producing soundness theorem.

## Stage 7 bounded pattern coverage

`backend/mrl/pattern-coverage.ts` checks finite constructor coverage, nested
constructor patterns, redundant branches, and constructor arity. Recursive
patterns are bounded by a configured depth. The checker reports stable
`MRL-COVERAGE-*` diagnostics and does not claim Lean4's complete pattern
compiler, inaccessible-pattern analysis, or coverage completeness theorem.

## Stage 8 direct recursive induction hypotheses

The Stage 8 extension above exposes direct recursive field results as named
induction hypotheses during `induction` branch checking. The non-recursive
branch supplies a single non-dependent result type, which is then checked for
each recursive branch. This is an executable responsibility boundary for
simple structural induction and does not claim complete Lean4 recursor or
termination support.

An `induction` term may also provide an explicit `motive` lambda. The bounded
checker requires a function from the eliminated inductive to a universe-valued
result and checks each constructor branch against that motive instantiated at
the constructor pattern. Direct recursive fields receive an induction
hypothesis at the same instantiated motive. This remains a small dependent
elimination slice. It does not infer motives, support indexed families,
generate general recursors, or provide Lean4 dependent eliminator semantics.

`InductiveKernel.addMutual` registers a mutually recursive group atomically.
Constructor field types may refer to any declaration in the same group, and
cross-group constructor applications are type checked after registration. This
stage closes declaration, constructor typing, and the bounded positivity
boundary. It does not generate mutual recursors, infer recursive induction
hypotheses for other group members, or provide Lean4's complete positivity and
termination checker.

## Stage 9 bounded strict positivity

`InductiveKernel` rejects a declaration group when a member of that group has
negative polarity after traversing constructor-field `Pi` or lambda domains.
Each domain crossing flips polarity, while codomains and application arguments
retain it. Bound variables are tracked so a shadowing parameter is not mistaken
for a recursive name. The check is performed before the group is committed, so
a failed positivity check cannot leave a partially registered declaration.

This is a structural first-order boundary for the current `DTerm` AST. It does
not unfold aliases, reason about arbitrary type constructors, or prove Lean4's
full strict-positivity theorem. Nested positive occurrences are admitted for
declaration typing, while the existing induction surface still exposes only
direct recursive fields.
