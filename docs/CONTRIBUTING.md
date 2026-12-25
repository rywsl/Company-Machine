# Contributing to Machine Agent Org

[Development and verification](en/development.md) · [Repository guidelines](../AGENTS.md) · [CLA v1.0](legal/CLA.md)

## How to submit

Issues and discussion require no agreement. Include a minimal reproduction, expected and actual results, and remove secrets, customer data and private logs. For code, documentation or assets, explain the change, verification and the origin and terms of third-party materials. Update specifications, acceptance tests and guides with behavior changes. Commit each stage and run `bun run verify:bun` before pushing.

To check the default script boundary with the Lean kernel, set `LEAN_EXE` to the Lean 4 executable (tested with 4.19.0) and run `bun test ./backend/tests/machine-proof.test.ts` from the repository root. This checks eight theorems across script decisions and resident lifecycles. It rejects an unknown-effect retry and a restart after a manual stop. Without Lean the test still compares the evaluator, dispatch table and checked-in proof data for every input. These proofs cover the finite decision function only.

External contributors should read the [contributor agreement](legal/CLA.md) before merge. **You retain ownership and permit the Maintainer to sublicense your work on proprietary commercial terms.** If you agree, post the following in your own pull request comment, replacing the brackets. Each contributor confirms their own work. Representatives should identify the entity and their role. Keep private contact details and identity documents out of public comments.

> On behalf of [myself or the entity I represent], I accept the MAO Contributor License Agreement v1.0 for my contributions to this pull request through [full commit SHA]. I have authority to grant its copyright and patent licenses, including commercial sublicensing.

Before merging, maintainers check all contributors, authority, agreement version and final changes. Record the comment link, date, revision and permalink to the accepted agreement. Ask for confirmation of additional contributions. A submission, automatic checkbox or merge alone does not establish express acceptance. Check separate rights for earlier contributions independently.
