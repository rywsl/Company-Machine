[简体中文](../zh-CN/prompt-evaluation.md) · **English** · [日本語](../ja/prompt-evaluation.md) · [한국어](../ko/prompt-evaluation.md) · [Français](../fr/prompt-evaluation.md) · [Deutsch](../de/prompt-evaluation.md) · [Español](../es/prompt-evaluation.md) · [Português (BR)](../pt-BR/prompt-evaluation.md) · [Русский](../ru/prompt-evaluation.md)

# Evaluating MAO prompts

Start with a specific question. For example, when automatic backoff is exhausted, does the Operator give the Foreman the checkpoint and recovery time without asking the user to handle throttling? Inspect the rule, preview the input and decide whether to run a model. **Real model calls require an explicit `--live` and may incur charges. They are outside business acceptance, the offline ACP matrix and release checks.**

## Preview the model input

From the repository root with project dependencies installed, run these commands without model credentials.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

- `inspect` shows the source path, situation, purpose, expected and prohibited behavior, localized text and directly associated scenarios. Use `--role foreman` or `--role operator` to include that role and shared entries.
- `dependencies` traces skills, capabilities, context fields and source declarations. `parents` lists referring prompts, `scenarios` follows target dependencies and `impacted` also considers rendered or mounted material.
- `render` shows the `text` sent to the Harness, the prompt `ids` and the `mounted` resource IDs available on demand for each step. A collaboration preview has no prior live receipt. Assertions and script holdout inputs stay out of the task.
- `eval:prompt` checks the configuration and renders a plan by default. With `evaluated: false`, no model behavior was observed. Review `profiles`, `scenarios`, `languages` and `samples` before starting a live run.

The [role manifest](../../prompts/manifest.yaml) sets contract order and conditions. The [prompt specification](../../spec/system/prompts.md) describes fields, variables and dependencies. Maintain `zh-CN` and `en-US` together in each YAML record, updating the version and related scenarios. Run `bun run prompt:index` to regenerate the import index and three published skill files, then repeat the audit. Edit the YAML sources because generation overwrites `SKILL.md`. MAO ships prompts with its code.

`--all-locales` covers nine prompt languages. Use `--locale ja-JP` to check just Japanese. Entries listed under `locales.native` require all nine translations with matching variables and references. They cover role instructions, task guidance and common receipts. Other technical contracts and mounted files use Chinese or English, with English shared by the seven additional languages. Scenarios require Chinese and English tasks and may include other translations. If a task lacks a translation, the runner pairs the English sample with the selected role language. The interface language is independent. Changes apply to subsequent turns.

### Check business isolation offline

```bash
bun run prompt:inspect --id shared.work-contract
bun run prompt:dependencies --id shared.work-contract
bun test --no-env-file ./backend/tests/foreman-skill.test.ts
```

Have the Foreman check the current architecture and use `business.units` with a single Operator ID to inspect `operatorInstructions`. Compare the rules with the frozen design when diagnosing a past attempt. Keep the business's decision criteria, scope, exceptions and stopping rules in its contract, instructions and private skills.

Use two units with conflicting requirements. A research unit may require checking replies and counterevidence, while a stock report may deliberately return only the highest ranked item. Verify the selected languages, including the mounted files. Each task must receive its own rules only. Review access checks, receipts, role boundaries and recovery independently. Offline rendering verifies the supplied context. Model decisions and production acceptance require separate evidence.

## Select scenarios and assertions

| Level | What to observe | Example |
| --- | --- | --- |
| L1 | Role boundaries and when to stop | `operator.handoff` |
| L2 | Applying a rule to a decision | `foreman.repeatable-mode` |
| L3 | Acting on tool receipts | `operator.throttled` |
| L4 | Creating or repairing a program and checking its execution | `operator.first-execution`, `operator.repair-program` |
| L5 | Handing the outcome of an action to another role | `collaboration.rate-limit` |

Repeat `--scenario` to select several IDs. Other filters include `--level L3`, `--role operator` and `--prompt operator.diagnose`. The prompt filter prefers scenarios targeting the prompt or depending on it through their targets. With no such match, it uses the wider impact set. **Role filters keep entire scenarios.** A collaboration containing the selected role can call both models. Choose a single-role scenario to try just one model. The default language comes from the manifest. Choose either `--locale en-US` or `--all-locales`.

For new scenarios, see [Operator recovery](../../evals/scenarios/operator/recovery.yaml) and [role handoffs](../../evals/scenarios/collaboration/escalation.yaml). Specify a unique ID, level, description, target prompts and the role, mode and bilingual task for each step. Supply platform facts in `context` and synthetic replies in `fixtures`. In `expect`, use `required` for ordered successful calls, `args` for fields that must match in one successful call, `firstWrite` for the first mutation, `forbidden` for prohibited calls and `stopAfter` to check that calls stop after acceptance. Use `all` and `none` for regular expressions on the answer.

These offline tests exercise the auditor, rendering in nine locales, simulated mailbox, handoffs and replay evidence checks. They do not start a real model or establish whether it can write a working script.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
```

## Understand the live execution boundaries

[Baselines](../../evals/baselines.yaml) select evaluation models only. Production and evaluation compose instructions from the same role rules. Make the appropriate ACP Harness and model access available locally. The runner checks the negotiated model and reasoning setting. Investigate missing confirmations or mismatches as environment issues.

| Role | Harness | Baseline | Effort | Process credential | Optional endpoint |
| --- | --- | --- | --- | --- | --- |
| Foreman | `codex` | `gpt-6.2-sol` | `medium` | `OPENAI_API_KEY` | `OPENAI_BASE_URL` |
| Operator | `deepseek-harness` | `deepseek-flash` | `off` | `DEEPSEEK_API_KEY` | `DEEPSEEK_BASE_URL` |

Inject the required environment variables into the evaluation process through a trusted secret manager. The scripts use `--no-env-file`. Endpoints must use HTTPS without user information, queries or fragments. Keep keys out of YAML, command arguments, examples, reports and version control. Use synthetic inputs only.

**The live Harness runs on your machine.** Each step has temporary working and configuration directories and a simulated mailbox. MAO operations use synthetic receipts. Model calls still reach the provider. Temporary directories do not isolate operating system permissions. On Windows, a temporary `USERPROFILE` can still leave native tools with the current account's file and network access. Use a restricted account or isolated environment and review scenarios, mounts and historical instructions before running them.

**L4 uses a separate container for script verification.** Prepare Docker or Podman with the [image pinned by `machineBaseImage`](../../backend/runtime/machine-service-ports.ts). The runner checks Docker first, then Podman. It uses an existing local image only. A missing image makes verification unavailable. The container runs unprivileged with networking disabled, a read-only runner mount and candidate bytes supplied over stdin. It receives neither the repository mount nor the model key. These restrictions apply to script replay only. Checks cover the original and unseen inputs, existing and missing receipts, throttling, and delivery through temporary synchronous and asynchronous MAO control planes. L5 forwards the selected successful operation, arguments and receipt to the next role.

## Run manually and interpret reports

After checking the environment and budget, the following commands contact the real models.

```bash
bun run eval:prompt --scenario foreman.repeatable-mode --locale zh-CN --live
bun run eval:prompt --scenario operator.throttled --all-locales --repeat 2 --jobs 1 --timeout 240 --live
```

`--repeat` runs each scenario and language combination 1 to 50 times, default 1. `--jobs` permits 1 to 8 concurrent jobs, default 1. `--timeout` allows 1 to 1200 seconds per Harness step, default 240. Sample count is scenarios × languages × repetitions × variants. One collaboration sample can start several sessions.

Each live run gets a directory under `output/prompt-evals/`. Start with failed assertions and environment errors in `summary.json`. Open the relevant sample to inspect `negotiated`, `trace`, `grade.checks`, `execution` and the answer. Check `plan.json` for the baselines and version digests. Traces are redacted, but review responses and arguments before sharing. Context occupancy does not measure total billable usage. Empty cost fields do not mean zero cost.

- `pass` means all checks for this scenario succeeded. Behavior outside the assertions needs separate review.
- `fail` means a behavioral or program check failed. Locate the first divergence and review the template, scenario input and receipts.
- `unavailable` means usable evidence was missing, for example after a configuration mismatch, timeout or missing container. Fix the environment and repeat the scenario.

`platformHandoff` identifies a session ended by the platform on acceptance. This does not establish that a model would stop voluntarily. `cleanupWarnings` lists temporary workspaces still held by another process after the session ends. Exit code 2 indicates a command error, any unavailable sample in either variant or incomplete workspace cleanup. Code 1 indicates a current-version failure with no unavailable samples. Code 0 can also mean a successful offline preflight.

## Compare prompt versions

```bash
bun run eval:prompt --changed
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

By default, `--changed` uses Git `HEAD` to select impacted cases and evaluates only the working tree. `--compare REF` pairs the working tree with a Git reference that resolves to a commit. The flags can be combined. The example compares uncommitted edits to committed YAML. With a clean tree, choose an earlier compatible revision. Inspect the plan before manually adding `--live` for a real comparison.

The runner reads only `prompts/` from the older commit without checking out old code. Both variants use the current scenarios, assertions, runner, tools and role baselines. The older commit needs a compatible YAML manifest and required templates. Code, fixture or baseline changes alone do not trigger prompt change selection. Select the relevant cases explicitly. Review `comparison` by scenario, language, iteration and fixture digest for improvements, regressions, unchanged outcomes and unavailable pairs. Both variants failing also counts as unchanged. Model output can vary, so review repeated observations and actual actions before revising instructions.
