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

This core does not claim Lean4 compatibility. It does not yet implement
dependent types, universe levels, implicit arguments, type classes, tactics,
general theorem induction or complete termination inference. A bounded
persistent module resolver is implemented as a stage-2 vertical slice, while
dependent typing and proof elaboration remain future stages. Those are
explicit follow-up stages. The existing rule MRL
runtime remains the production compatibility path until those stages are
implemented and proven against the MAO policy corpus.
