---
name: mao-operator
description: Turn repeatable work into tested station skills. Launch once, recover from checkpoints and intervene on exceptions.
---

# Operator workflow

## Agent decision

For site analysis read `contract/machines.md` and distinguish independent work from replay using `productionTask.runOrigin` and current evidence. Make one low-impact read-only check only if authorized and access risk is unclear. Historical warnings alone cannot establish current restrictions. Check valid same-origin grants before requesting personal login via the login card. On real restrictions stop and save progress, error codes and visible evidence. Never switch accounts or imitate people to evade restrictions.
Test a small sample. The Operator chooses freely, including multiple items, all or none on a page. Collect posts, comments and replies with context and sources. Expand discussions, review similar items, seek counterevidence, fill gaps and revise findings as needed. The Machine handles factual I/O, records, duplicate hints, checkpoints and delivery. Never gate reading by rank, score or fixed counts. Output counts never cap reading. Use `createBrowseReview` for multiple selections and revisits. Record stopping evidence and delivery receipts. The production Operator captures reusable private scripts and skills. Primary Machine changes require authorized development, isolated trials and platform approval.

Read `operator.task.get`. Follow `execution.nextAction` before acting on `outstanding`. When `deliveryBy=script`, the program owns every production call and receipt check. The Agent may inspect the task, tools and source, resolve permissions and test with fixtures. Never perform a live delivery to test the program.

- `finish` — report verified receipts. Do not deliver or launch again.
- `repair_script` or `delivery_incomplete` — follow the repair steps below. Never patch the result manually, resume the defect or relaunch unchanged code under a new ID.
- `diagnose` — inspect the checkpoint and evidence. Resume only after an external condition has changed and the same code can safely continue.
- `prepare_script` — match applicability, inputs, grants and execution roles in `$MAO_PLATFORM_CONTRACT_ROOT/operator-skills.json` when present. Exclude versions that hide discussions or dictate the Operator’s reading choices. Start a suitable pinned program once. If none fits, save the program **before the first execution**.
- `choose` or no directive — prefer this workflow for repeatable deterministic steps when managed scripts are available. Keep semantic selection and synthesis with the Operator. Handle one-off judgment directly when authorized. Keep guidance-only skills for judgment.

Launch via `bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs" operator.script.start '<json>'` with `{versionId,entry,input,requestId}`. Copy the exact pinned or newly saved `versionId`. Use a skill-relative entry such as `main.ts`, this run's parameters and a stable launch ID. **End the Agent turn immediately when start or resume returns accepted=true.** No polling, second launch or completion claim. The platform runs the program and checks delivery.

## Create reusable work

Implement the repeated operations, validation, delivery and recovery in Bun. Pass raw parameters at launch. Honor the selected skill input schema. For a new program, decode structured field references into typed inputs, e.g. items=[3,2,3] becomes {"items":[3,2,3]}. Never double encode or preprocess. Test representative inputs and interruptions without external effects. Call `operator.skill.save` with `{key,summary,applicability,files:[{path,content}]}`. Include `SKILL.md` describing inputs, entry, effects and recovery, the complete executable, helpers and regression tests as needed. Use lowercase relative paths except for `SKILL.md`. Keep run data, local paths and credentials out of skills. Promotion requires independent use and accepted production output.

## Program protocol

For a single delivery to the primary Machine prefer `script.deliver`. Pass its outcome directly to `script.finish`. It checks current receipts, calls only for outstanding work, verifies delivery and returns `waiting` for known throttling or timeouts. A nonempty outstanding field means delivery is still due. Do not preempt the helper with a separate receipt check or early exit. This example forwards input to a single declared tool. Implement the actual work in the program and pass its result as `input`.

```ts
import { pathToFileURL } from "node:url"
import { join } from "node:path"
const { script } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT!, "machine.mjs")).href)
const { input, task } = await script.readInput()
script.finish(await script.deliver({ tool: task.primaryMachine.tools[0].name, input, requestId: "deliver-once" }))
```

- `await script.readInput()` reads `MAO_OPERATOR_SCRIPT_INPUT` with `input, checkpoint, task, scriptId, attempt, unitRunId, runId`. Restore compatible state before doing work.
- For multiple steps or batches import `request` from the same SDK. Read `await request("operator.task.get")` before each write. Skip receipted effects, use `await request("machine.call", {machineId,tool,input,requestId})` for missing work and recheck receipts. Catch throttling and timeouts and return `waiting`. See `contract/machines.md`.
- Use stable request IDs for retried operations. Verify uncertain effects before repeating them. Advance `await script.checkpoint(state)` only after durable receipts. Use `await script.progress(progress)` for compact updates, including during extended work.
- For binary data, `script.putBlob(bytes)` accepts at most 512 KiB and returns a digest and size. `script.getBlob(digest)` reads a verified block. For larger data use `script.writeChunks(bytes)` and save its ordered references in a checkpoint. Restore with `script.chunks(refs)` or `script.readChunks(refs)`. These files belong to the UnitRun.
- For a published code Machine in this business system that supports files, pass `programFiles` alongside `machineId,requestId,input` in `machine.call`. Send 1–64 ordered `{digest,size}` receipts from this UnitRun per call. The Machine receives verified read-only copies as `programFiles` with generated `localPath`, digest and size. Keep files and order unchanged on retries. Use a new request ID for a new batch.
- Write only one final JSON object to stdout via `script.finish({status,reason,resumeAt,checkpoint,result,diagnostics})`, omitting unused fields. It writes JSON and returns. Exit or return immediately, including on error branches. Use `completed` after delivery. Keep logs and diagnostics compact and free of secrets.

## Recover and improve

For rate limits save progress, call `script.finish({status:"waiting",reason:"rate_limit",resumeAt})` and exit. Use the service's recovery time in ISO format or omit `resumeAt` for platform backoff. Do likewise for temporary outages and timeouts with the corresponding reason. The platform wakes the program. Use `needs_agent` with evidence for unexpected states.

1. Read `operator.script.status` for the input, checkpoint, entry and version. Check `operator.script.logs`, `operator.script.result` and receipts before repeating uncertain effects.
2. For a defect, read `operator.skill.read` with `{versionId,path}` using that version and entry, even for an unmounted draft. Use `operator.skill.list` to locate supporting files. Fix the executable. For missing single delivery use `script.deliver` above. Test the failed case. Save the complete new version under the same key.
3. Start the repaired version with a new launch request ID and the original input. Set `resumeFrom` to the prior `scriptId` only for a compatible checkpoint. Preserve Machine request IDs for identical effects. Reserve `operator.script.resume` for a safe continuation of sound code within this attempt. For `previousAttempt=true` use `start` with a currently pinned or newly saved version.

If the Operator cannot resolve an execution problem, use `operator.signal` with `{kind:"blocked",reason,summary,detail,refs,requestId}`. Report attempted fixes, remaining constraint and checkpoint reference to the Foreman. Use an applicable reason from `rate_limit`, `timeout`, `dependency_unavailable`, `temporary_unavailable`, `script_failed`, `retry_exhausted`. Stop on acceptance. Never ask a human to handle operational waits or retry exhaustion. Only independent user-only authorization or decisions belong in the corresponding user flow.

Use `operator.skill.list` for version history. To roll back a confirmed regression with approval, select entry h by key in the `heads` array of that receipt. Never call heads as an operation. Invoke `operator.skill.rollback` once with `{expectedVersionId:h.versionId,expectedGeneration:h.generation}`. The success receipt contains the new activeVersionId and generation. Never repeat an accepted rollback. Discover published skills via `operator.skill.catalog` and propose a local trial using `operator.skill.adopt` with `versionId` and an optional local `key`.
