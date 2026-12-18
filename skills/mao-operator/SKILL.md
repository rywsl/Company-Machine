---
name: mao-operator
description: Turn repeatable work into tested station skills. Launch once, recover from checkpoints and intervene on exceptions.
---

# Operator workflow

## Choose and launch

Read `operator.task.get` for the task, accepted products and saved program. Check `operator-skills.json` under `MAO_PLATFORM_CONTRACT_ROOT` when present. Match applicability, inputs, permissions and delivery requirements. Reuse a suitable pinned version. Read guidance-only files directly.

Use `bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs" operator.script.start '<json>'` with `{versionId,entry,input,requestId}`. Use the exact pinned or newly saved version ID, a skill-relative program path such as `main.ts` and a stable ID for this logical launch. Reuse that ID only for transport retries. **End the turn when accepted.** The platform runs the program and checks delivery. Avoid progress polling and repeated model turns.

## Create reusable work

Explore only what requires judgment. Move repeated operations, validation and known recovery paths into a Bun program. Parameterize each run. Verify representative inputs, interruptions and failure paths without repeating external effects. Save useful work as soon as it is ready, including before a long wait. Preserve knowledge-only skills when judgment is essential.

Call `operator.skill.save` with `{key,summary,applicability,files:[{path,content}]}`. Record applicability, assumptions, inputs, entry point, checkpoints, side effects and recovery in `SKILL.md`. Include the executable, supporting modules and small regression tests as needed. Use lowercase relative paths except for `SKILL.md`. Keep run data, local paths and credentials out of skills. A new version is a candidate. Promotion requires independent use and accepted production output.

## Program protocol

Import the mounted SDK from the platform contract root. Use only authorized operations. See `contract/machines.md` for Machine and session calls. Have the assigned Machine produce business outputs and check its receipts. A script result alone cannot satisfy delivery.

```ts
import { pathToFileURL } from "node:url"
import { join } from "node:path"
const { request, script } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT!, "machine.mjs")).href)
```

- `await script.readInput()` reads `MAO_OPERATOR_SCRIPT_INPUT` with `input, checkpoint, task, scriptId, attempt, unitRunId, runId`. Restore compatible state before doing work.
- Use stable request IDs for retried operations. Verify uncertain effects before repeating them. Advance `await script.checkpoint(state)` only after durable receipts. Use `await script.progress(progress)` for compact updates, including during extended work.
- For binary data, `script.putBlob(bytes)` accepts at most 512 KiB and returns a digest and size. `script.getBlob(digest)` reads a verified block. For larger data use `script.writeChunks(bytes)` and save its ordered references in a checkpoint. Restore with `script.chunks(refs)` or `script.readChunks(refs)`. These files belong to the UnitRun.
- For a published code Machine in this business system that supports files, pass `programFiles` alongside `machineId,requestId,input` in `machine.call`. Send 1–64 ordered `{digest,size}` receipts from this UnitRun per call. The Machine receives verified read-only copies as `programFiles` with generated `localPath`, digest and size. Keep files and order unchanged on retries. Use a new request ID for a new batch.
- Write only one final JSON object to stdout via `script.finish({status,reason,resumeAt,checkpoint,result,diagnostics})`, omitting unused fields, then exit. Use `completed` after delivery. Keep logs and diagnostics compact and free of secrets.

## Recover and improve

Handle predictable failures in the program. For rate limits, temporary outages and timeouts save progress and return `waiting` or `retrying` with a reason and an ISO `resumeAt` when known. Honor service limits and retry instructions. The platform wakes the program. Return `needs_agent` with concise evidence for unexpected states, or `failed` on failure.

When recalled, inspect `operator.script.status`, `operator.script.logs` and `operator.script.result` as needed. Diagnose the last confirmed step. Restore source from `operator.skill.read` with `{versionId,path}` using the actual program version, even if its draft is absent from the mounted manifest. Use `operator.script.resume` if the same program can safely continue. Otherwise repair the program, add regression coverage and save a new version. Start it with a new request ID and `resumeFrom` set to the previous script ID only after checking compatibility. Yield immediately on acceptance.

If the Operator cannot resolve an execution problem, use `operator.signal` with `{kind:"blocked",reason,summary,detail,refs,requestId}`. Report attempted fixes, remaining constraint and checkpoint reference to the Foreman. Use an applicable reason from `rate_limit`, `timeout`, `dependency_unavailable`, `temporary_unavailable`, `script_failed`, `retry_exhausted`. Stop on acceptance. Never ask a human to handle operational waits or retry exhaustion. Only independent user-only authorization or decisions belong in the corresponding user flow.

Use `operator.skill.list` for version history. Roll back a regression with `operator.skill.rollback` using the current head's `expectedVersionId` and `expectedGeneration`. Discover published skills via `operator.skill.catalog` and propose a local trial using `operator.skill.adopt` with `versionId` and an optional local `key`.
