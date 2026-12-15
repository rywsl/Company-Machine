**English** · [简体中文](../zh-CN/getting-started.md) · [日本語](../ja/getting-started.md) · [한국어](../ko/getting-started.md) · [Français](../fr/getting-started.md) · [Deutsch](../de/getting-started.md) · [Español](../es/getting-started.md) · [Português (BR)](../pt-BR/getting-started.md) · [Русский](../ru/getting-started.md)

# From an empty factory to a first delivery

Choose a small project you may use and a sample with no sensitive data. For example, take a script that groups CSV rows by category. Use three rows so you can check the totals by hand. Test the workflow before connecting it to downstream systems.

## 1. Start and check the local factory

Use Bun 1.4.5 as specified in the [manifest](../../package.json). Run these commands at the repository root.

```bash
bun start
```

The first launch installs missing runtime packages over the network. If the bundled Web build is missing, Bun installs build dependencies and compiles it too. Use a writable directory. New factories default to local execution without a container engine.

Keep the server running and open [the Web App](http://127.0.0.1:3000/). In another terminal, check the default local factory from the same directory with the same environment.

```bash
bun run factory status
bun run factory runtime status
```

- If the page does not load, check the address printed by the server and the build in `frontend/dist`. Rebuild after editing the frontend.
- Check [service health](http://127.0.0.1:3000/healthz). If [readiness](http://127.0.0.1:3000/readyz) returns 503, use the [runtime guide](runtime.md) to check local state storage and the selected runtime.
- If you have a trusted package, [import the archive](business-archives.md), complete acceptance and proceed to step 4.

## 2. Configure Foreman and add a project

1. Open the Foreman panel and configure its Harness. Codex is enabled initially. Enable Claude Code or another Harness in Settings before use. Select the service account’s local login or configure an API key. The local model value `default` uses the current session model. Other profiles let you choose an interface, endpoint, credential source and model. Reuse a saved credential or enter a key in the vault. Supply connection details before syncing the model list. Save and check connectivity. Model calls may incur charges.
2. On the dashboard select **Import project** (导入项目), or open an existing production unit and select **Add project** (添加项目). Supply a repository URL, project files or a local folder. Confirm the source and destination before handing the project to Foreman (交给 Foreman 搭建). This queues a setup request immediately. Switching to plan mode afterward affects future requests.
3. Reference the project in the conversation. Specify the input, output and acceptance criteria. For example, “Read the sample CSV, group by category and sum each group. Write summary.csv, keep the original and hold external delivery.” Use project resource cards for secrets. Keep them out of chat and source control.

## 3. Review the plan and graph

For review before execution, select **Plan mode** before sending the request. Wait for the draft to become ready. Check which files may change, which Machines will run and which external services are needed. Choose **Suggest changes** or **Execute plan**. Follow the execution request in the same conversation.

Open the production unit and inspect the project, Operator, callable Machines, dependencies and delivery criteria. If the Operator has a missing or mismatched Harness, configure its own profile and model. Reference the affected node when asking Foreman to fix a binding. See [concepts](concepts.md) for the distinction between a scheduled step and a tool.

## 4. Debug before starting downstream work

Expand the business run console. Fill in parameters and review the selected input materials and upstream products. **Debug** runs only the current production unit. It performs real work, so use test destinations for external actions. Keep the run ID and open its details to inspect each step.

| What you see | What to do |
| --- | --- |
| Queued | Check the runtime and bindings. Dispatch the queued run if needed. |
| Waiting for resources or blocked | Inspect requests, permissions and errors. Supply a project secret through its card, or mark a source tool ready after installing it. Check the original run for recovery. |
| Paused | Continue the session on that record. Foreman conversations and business runs have separate pause controls. You can answer questions, grant access and supply credentials while a run is paused. Resuming the run delivers saved answers and keeps unresolved requests waiting. |
| Failed | Reference the failing step when asking Foreman to investigate. Confirm the repair and check previous external effects before retrying. |
| Need to stop | Cancel a queued, running or paused run. Check any data already sent separately. |

## 5. Accept and deliver

Open the output in assets and check its contents, project, inputs and production record. For the sample, compare group subtotals and the grand total. Check all parallel steps and the final run status. To include downstream units, inspect the factory links and choose **Start**. Connected units are triggered after the current unit succeeds.

For external integration, open the inbound and delivery panel to configure an ingress route or delivery subscription. Check the destination, events, authentication and signing secret reference. Inspect recent deliveries for status, attempts and response codes, and confirm receipt with the destination. If only delivery failed, check for prior processing before fixing and retrying that delivery.

[Guides](README.md) · [Runtime](runtime.md) · [CLI](cli.md)
