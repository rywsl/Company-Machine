# Contributor guidelines

- You may revise code, `spec/`, and acceptance tests in any order as you verify the changes. If the specification, implementation, and tests disagree, resolve the discrepancies in the same change and rerun the consistency checks.
- When behavior changes, update the [component specifications](spec/system/README.md) and affected user guides. Link Section 2 to implementation declarations and Section 7 to the acceptance tests that actually run. Register new acceptance test files in the [test map](spec/system/testing.md). You can run `bun run docs:check` first to check references.
- Before pushing, run the full validation suite with `bun run verify:bun` from the repository root. This command calls `tools/harness.ts`. If you change any deliverables after validation, rerun the suite before pushing.
- Do not add dependencies, call LLM APIs from the control plane, use `shell=True`, or weaken tests to pass validation.
- All agents must use Conventional Commits for commit titles. The format is `<type>(<scope>): <subject>`, for example `docs(agents): standardize commit titles`. The type, scope, and short summary are all required.
- Preserve unrelated changes. For implementation work under version control, run targeted tests and commit locally at each stage. By default, push all commits for the task together once the work is complete and full validation passes. Follow any explicit user instructions for read-only work, local-only changes, or other delivery arrangements.
