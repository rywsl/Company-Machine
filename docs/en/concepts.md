**English** · [简体中文](../zh-CN/concepts.md) · [日本語](../ja/concepts.md) · [한국어](../ko/concepts.md) · [Français](../fr/concepts.md) · [Deutsch](../de/concepts.md) · [Español](../es/concepts.md) · [Português (BR)](../pt-BR/concepts.md) · [Русский](../ru/concepts.md)

# Core concepts

## Follow a run through the factory

| Layer | Where to look |
| --- | --- |
| Factory and production units | The factory graph shows units and downstream links. Open a unit to inspect its `BusinessSystem` graph, projects and runs. |
| Project | Holds a source, requirements and resource requests. Several projects can belong to the same system. |
| Foreman and Harness | Foreman interprets goals, coordinates work and investigates faults. A Harness runs the agent session. Foreman and Operators can have separate profiles. |
| Operator and Machine | An Operator performs work using Machine tools. Machines encapsulate business capabilities, shared state and resource bindings. |
| Business and unit runs | A `BusinessRun` tracks the overall outcome. A `UnitRun` records an individual step’s attempt, session, inputs, outputs and errors. |
| Materials and products | Materials are inputs you can reference. Business products carry production evidence and can serve as inputs in a later run. |

## Checking which graph a run uses

Open the graph version list to see the active graph. Before the first publication, reopening the list refreshes the workstations and links, including projects added in another tab. If the version changes before you save or roll back, record your edits, reopen the list and merge your edits into the latest graph. For systems with a declared production architecture, the list is read-only. Ask the Foreman to update the architecture. New runs use the updated graph and contracts. Existing runs keep their original versions.

If a system has a published version, shadow samples or a production architecture, registering another project preserves the current graph and input parameters. Publish a graph change or ask the Foreman to update the architecture to include the new workstations.

When you resume a paused Foreman conversation in another tab, connected tabs follow its return to the queue and subsequent processing.

## Routing inputs with the same port name

If two units both have a `client` port, declare separate system parameters such as `client` and `otherClient`. Set each parameter’s `targetUnitId` to its intended unit and `targetPortId` to `client`. Each unit then receives its own customer data. A material can fill a single unassigned input of the matching kind. Use named parameters if several inputs match.

Match the system output’s `artifactKind` to the selected unit output. Check that each conversion connects matching product and material kinds and that the declared schema types are compatible.

## Inspecting a product

Choose **Preview** in the asset list or product details. In the preview window, browse grouped records, expand a row to inspect its evidence, or follow a source link. Switch to JSON to check nested fields, values and lists.

The preview shows saved business fields within your project access and filters credentials and local paths. If the preview is truncated, the JSON view also contains only part of the data. Use the original attachment, when available, to inspect the complete result. If a product has only a summary, ask the Foreman to check what the producing Machine delivered.

Preview keeps the original field names by default. When the business contract permits it, the producing Machine can declare labels, row titles, body and link fields, and a summary group in the product or its JSON attachment. These hints apply only to this document. Links must come from the records themselves. Older products stay intact and can be inspected without hints.

```json
{
  "$preview": {
    "version": 1,
    "labels": { "rows": "Items", "total": "Total" },
    "groups": { "rows": { "title": "name", "body": "note", "link": "url", "linkLabel": "Open" } },
    "summary": "stats"
  },
  "rows": [{ "name": "A", "note": "OK", "url": "https://example.org/a" }],
  "stats": { "total": 1 }
}
```

## Checking business quality

Set an output port’s `acceptance.criteria` to `total >= 100`. The producing Machine supplies a number in the product’s `evidence.total`. The platform evaluates every unit and system condition. A missing value, the string `"100"` or a self-reported pass cannot satisfy that comparison.

For subjective criteria such as a professional tone, have the Foreman publish a different review Machine in the same system. Set `acceptance.reviewMachineId` and optionally `reviewTool`. Missing configuration blocks publication. The reviewer can read verified copies of the files and must return a decision with evidence, for example `{ "output": { "passed": true, "evidence": { "reason": "Checked terminology and citations" } } }`. Package installation remaps the reviewer to the destination.

Check `outstanding` and `receipts` in `operator.task.get`. Retry after correcting the product to obtain a fresh review. If the published reviewer has changed, check the configuration and start a new run.

## Why a downstream stage is still waiting after the Operator says it is done

Check the run for missing ports, product types and files. For a declared production stage, run `bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs" operator.task.get` within the current claim to review inputs, the assigned Machine, receipts and outstanding outputs. Follow the returned request instructions if the Machine is unavailable.

When multiple ports share one product type, the Machine must specify `portId` on each product. After the Foreman repairs the issue, retry the original stage. Downstream stages receive only accepted products on their own connections. A successful run with fresh production evidence closes the matching fault.

## Who authored a script

Adopting or renaming a published skill preserves the original script revision and writing context. Saving an edited revision records the current author. Separate attempts can independently save identical bytes without sharing an identity. Review, save and verify older scripts with missing provenance before publishing them again.

When a managed script leaves its permitted flow, the platform saves the checkpoint and repair responsibility together. Reconcile unresolved Machine calls before repeating an action. The original active attempt has five minutes to submit a replacement. The Foreman coordinates other contexts and overdue work. A successful delivery leaves the defect open until an independent trial verifies the replacement.

## Reviewing older runs after an upgrade

The upgrade restores a pending contract only when the original published snapshot, units, links and inputs agree. An administrator can call `inspectDeliveryHistory(store, systemId)` in `backend/src/production-history.ts` to review historical runs with incomplete evidence. The report lists run IDs, unit run IDs and empty deliveries. It never changes results or restarts completed work.

## Why a Machine may have no separate unit run

Under the [domain model](../../backend/src/models.ts), Machines declaring `authoredMachine` or `browserMachine` are callable by Operators. Look for tool calls, production evidence and products. An independently scheduled Machine has its own unit run. Parallel work must finish all required steps. Completion of one Operator tells you only that step’s progress.

Business run states are `queued`, `running`, `paused`, `completed`, `failed` and `cancelled`. A unit can also be `waiting_resources` or `blocked`. Foreman replies, plan execution, business runs and external delivery have separate statuses. For acceptance, check the run, products and destination receipt.

## When to look at the Registry

The constitution enforces `station_budget_usd` and `line_budget_usd` on declared Registry budgets, including at snapshot recovery. Equality passes. An overage fails even without a custom diagnostic. Each cap takes a single unconditional numeric value. Move conditional caps to separate relations and diagnostics before upgrading. Check actual spending in the budget ledger.

The Web factory uses persisted business graphs. Use the Registry for versioned recipes, type and rule checks, or release governance. A Line orchestrates Stations, a Job records execution, a Bean represents typed material and MRL expresses rules. A Registry binding can route a business through this execution path. Start diagnosis with the business run ID, then follow linked Line and Job records.

[Guides](README.md) · [First run](getting-started.md) · [Architecture and source map in Chinese](../architecture.md)
