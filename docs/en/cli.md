**English** · [简体中文](../zh-CN/cli.md) · [日本語](../ja/cli.md) · [한국어](../ko/cli.md) · [Français](../fr/cli.md) · [Deutsch](../de/cli.md) · [Español](../es/cli.md) · [Português (BR)](../pt-BR/cli.md) · [Русский](../ru/cli.md)

# CLI reference

To use English, set `MAO_LOCALE=en-US` in your environment and run `bun run factory status --help`. Startup messages, help and common argument errors use the first nonempty value in `MAO_LOCALE`, `LC_ALL`, `LC_MESSAGES` and `LANG`. Missing or unsupported values default to English. Commands, JSON fields, raw diagnostics and exit codes stay unchanged.

Run from the repository root. Prefix the commands in each table with `bun run factory`. Replace uppercase placeholders with actual IDs or paths. For example, `SYSTEM` identifies a business system and `RUN` identifies a run. Check the available options with these commands.

```bash
bun run factory --help
bun run factory project --help
bun run factory business --help
bun run factory runtime --help
bun run factory storage --help
bun run factory archive --help
```

## Local factory

| Command | Purpose |
| --- | --- |
| `serve` / `web` | Start a persistent server on port 3000 by default in either mode. The former reads the listening configuration and the latter binds to loopback. Build the Web App first. |
| `status` | Inspect local state. Check the working directory and `FACTORY_ROOT` first. |
| `runtime status` | Check the selected runtime, including local Bun. |
| `runtime ensure-ready` / `runtime doctor` | Attempt readiness and diagnose problems. In container mode the latter accepts `--image` to test a SHA-256 digest-pinned image. |
| `project intake --name NAME --folder PATH` | Add a local project. Use `--repo URL` for a real repository instead. |
| `business graph SYSTEM` / `business units SYSTEM` | Inspect the graph and its steps. |
| `business bind SYSTEM UNIT --harness ID` | Change an Operator binding. Optionally specify `--model ID`. |
| `business links` | Inspect links between production units. |
| `business run SYSTEM --mode debug` | Create a run for the current unit. Add `--input REF` for material. Use `--mode start` to trigger downstream units on success. |
| `business runs SYSTEM` / `business run-show SYSTEM RUN` | List runs or inspect diagnostics. |
| `foreman inbox` | Inspect the Foreman inbox. |

To check a production Operator's current instructions, the Foreman can call `business.units` with both `systemId` and `unitId` through its authorized mailbox. Read `operatorInstructions.requirements` and check the source. With `source=revision`, `revisionId` identifies the active revision. With `source=project`, the project requirements apply. The list command omits this text. When investigating a past run, check the instructions frozen for that run separately.

Common local commands open a factory in the current process. Keep the service running for background work. For ordinary control operations with production PostgreSQL or MySQL, use the asynchronous HTTP service. When HTTP authentication is enabled use a client that supplies the credentials. Machine tools produce business artifacts and conversion records. See [concepts](concepts.md).

## Foreman session API

As an administrator, post `{"name":"Development"}` to `/api/v1/foreman/sessions` and save the returned `id`. The optional `business_system_id` and `project_id` fix the scope at creation. Send `text`, `foreman_session_id` and that scope to `POST /api/web/talk`. Omit the session ID for the default conversation.

Named sessions process turns in queue order. Only administrators can view or control their messages, plans and pending actions. Project and business grants retain their existing access to the default conversation.

Use `GET /api/v1/foreman/sessions` to list sessions and append `/{id}` for history. POST to `/{id}/pause`, `/{id}/resume` or `/{id}/close` to control the queue. Pausing lets current work finish. Resolve outstanding turns and plans before closing. Post `{"enabled":true}` to `/{id}/plan-mode` to enable planning in one session. The system creates arbitration sessions and restricts their input to case work.

## Review interrupted work

Administrators can list interrupted work with `GET /api/v1/recovery`. For `UNIT_RESULT_UNKNOWN`, check the original service receipt. For `UNIT_HOST_BOUND`, verify the host and account. Keep credentials out of the review.

Post `requestId`, `reviewId` (the listed `id`), `runId` and `attempt` to `/api/v1/recovery/{unit_run_id}/claim`. Send the same identifiers with a new request ID to `/api/v1/recovery/{unit_run_id}/resolve` within 60 seconds. Include `token` from `result.token`, an `evidence` object containing a reference and conclusion, `resolution` and a boolean `requeue`. Reuse the exact request ID and content on a network retry.

Select `applied` and `requeue:false` for a confirmed external action. The unit stays on hold and the platform does not create a delivery receipt. Select `not_applied` for a verified non-event or `rebound` after checking the binding. Only those two outcomes permit an explicit `requeue:true` once the old task has stopped.

## Storage, archives and recovery

**Isolate the destination before importing or restoring.** `--root` sets only the factory root. `BUSINESS_DB_PATH`, `FACTORY_DB_PATH`, `MAO_SQLITE_DSN` and settings for remote databases, object storage and vaults can still point to the source. Prepare a separate environment for the target process, remove or replace source overrides and verify the actual database, bucket or prefix and secret store before proceeding. See [storage selection](../../backend/src/storage-factory.ts).

| Command | Purpose |
| --- | --- |
| `storage status` / `storage verify` | Probe configured providers or verify the state database and objects. Add `--json` for structured output. |
| `storage migrate --dry-run` | Preview migration. Check source, destination, providers and backup recovery before choosing to write. |
| `archive inspect SOURCE` / `archive verify SOURCE` | Inspect contents and verify integrity offline. |
| `archive export DEST ID...` | Export selected businesses. Repeat `--include-sensitive PATH` only for original data authorized for release. |
| `business export SYSTEM --package DEST` | Export a reviewed copy of a single business. |
| `business import PACKAGE --root NEW_ROOT` | Install in the chosen target. Check asynchronous mode requirements for resources and Registry bindings. |
| `business accept SYSTEM` | Run buyer acceptance with `MAO_ASYNC_SQL=1`. Optionally add `--bindings FILE`. |
| `platform backup create DEST` / `platform backup verify DEST` | Create or verify a platform backup. |
| `platform backup restore DEST --root NEW_ROOT` | Restore into an isolated target. Check resources and runtime before switching. |

`storage status` and `storage verify` use [synchronous SQL providers](../../backend/src/storage-sql.ts). Even when the HTTP service uses Bun.SQL, remote PostgreSQL or MySQL diagnostics require `psql` or `mysql` in the CLI environment. Set `MAO_POSTGRES_COMMAND` or `MAO_MYSQL_COMMAND` for a custom executable path.

Follow [Web import](business-archives.md) for archives requiring credential replacement. Registry `backup` handles a separate backup type. Use `registry check PATH` for Registry definitions, and `bean help` or `job help` for operations in that execution model.

[Guides](README.md) · [Runtime](runtime.md) · [Command dispatcher](../../backend/src/cli.ts)
