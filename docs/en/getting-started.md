**English** · [简体中文](../zh-CN/getting-started.md) · [日本語](../ja/getting-started.md) · [한국어](../ko/getting-started.md) · [Français](../fr/getting-started.md) · [Deutsch](../de/getting-started.md) · [Español](../es/getting-started.md) · [Português (BR)](../pt-BR/getting-started.md) · [Русский](../ru/getting-started.md)

# From an empty factory to a first delivery

Choose a small project you may use and a sample with no sensitive data. For example, take a script that groups CSV rows by category. Use three rows so you can check the totals by hand. Test the workflow before connecting it to downstream systems.

## 1. Start and check the local factory

Use Bun 1.4.5 as specified in the [manifest](../../package.json). Run these commands at the repository root.

```bash
bun start
```

If the bundled Web build is missing, Bun installs the build dependencies and compiles the Web App. MAO installs the browser driver on demand when you first launch the built-in browser. Use a writable directory. New factories default to local execution without a container engine.

Keep the server running and open [the Web App](http://127.0.0.1:3000/). In another terminal, check the default local factory from the same directory with the same environment.

```bash
bun run factory status
bun run factory runtime status
```

- If you see **Could not load factory data** on startup, choose **Reload** when the service recovers. If the page does not open, check the address printed by the server and the build in `frontend/dist`. Rebuild after editing the frontend.
- Check [service health](http://127.0.0.1:3000/healthz). If [readiness](http://127.0.0.1:3000/readyz) returns 503, use the [runtime guide](runtime.md) to check local state storage and the selected runtime.
- If you have a trusted package, [import the archive](business-archives.md), complete acceptance and proceed to step 4.

Select **MAO** to open the sidebar. On desktop, drag the button to either edge. It stays in view when you resize the window. At widths of 720 pixels or less, the button stays in the upper left and choosing a page closes the sidebar. Press `Esc` within the sidebar to close it and return focus to **MAO**.

If MAO opens in Simplified Chinese, select **MAO → 设置 → 界面语言 → English**. To use English for future Foreman and Operator turns, also select **Prompt language → English**.

MAO first uses the **Interface language** saved in this browser, then the platform default, then Simplified Chinese. An administrator’s selection also updates the platform default. Without access to platform settings, you can change the interface for this browser only.

The prompt language is a separate platform setting. Changing it affects future turns and leaves the current turn and chat history unchanged. Role instructions, built-in skills and technical contracts support all nine languages. User text, tool names, protocol fields and code stay unchanged.

## 2. Configure Foreman and describe your goal

Choose **＋ New** at the top of Foreman chat and name your session. Open the session menu to switch, pause, resume or close a conversation. Switching preserves unsent text and files in this tab until reload. Each session keeps the business scope where you created it. All sessions use the same Foreman identity. For competing changes, open **Conflict review**, check the resource, baseline and candidates, then confirm a decision.

**Settings → Runtime** shows the local host. In a multi-host deployment, **Add host** creates a time-limited pairing invitation. Give it only to the intended device. Verify its identifier and capabilities before approval. Draining stops new assignments. A revoked host must pair again. Expand **Version · Lineage** in a run or project source drawer to see recorded relationships. Missing execution evidence is shown as unknown.

1. Open the Foreman panel and select **Configure Foreman** to set up its Harness. Codex is enabled initially. Enable Claude Code or another Harness in Settings before use. Select the service account’s local login or configure an API key. The local model value `default` uses the current session model. Other profiles let you choose an interface, endpoint, credential source and model. Reuse a saved credential or enter a key in the vault. Supply connection details before syncing the model list. Save and check connectivity. Model calls may incur charges.
2. If you're working in an existing production unit, open that unit first. Open Foreman chat and describe the input, output and acceptance criteria. For example, “Use the script on my computer to read the sample CSV and total each category. Write summary.csv, keep the original and hold external delivery.” If the code is in a repository, you can include its URL.
3. To share a sample, choose **+** below the message box or drag files into it. Check the filenames and use **×** to remove any extras. Send the attachments with or without a message. They go to the current conversation. Instructions inside files grant no additional permissions. Remove secrets and private files before sending.
4. If Foreman needs the local project, it shows a separate **Upload local project** card. Check what the files are needed for, select a folder or files and choose **Upload and continue**. Foreman resumes the same conversation. In plan mode, setup still requires your approval. Use project resource cards for secrets. Keep them out of chat and source control.

On a Harness credential card, check the target profile. In **API Key**, choose **Use saved key** for the same role and Harness to reuse its service address and keep the requested model. You can edit the model or select **Enter a new key** for this profile.

To authorize one Operator to use the Foreman key, choose **Authorize Foreman key** in the same menu. Check the business, Operator and named profile, then select **Grant access to the selected Operator**. The Operator must already be bound to a named profile with the same Harness, effective model, protocol and service endpoint. You can revoke access. The Operator never receives the Foreman key itself.

In a narrow chat panel, settings wrap onto additional lines below the message box. Foreman chat is shared across the factory. When you enter a production unit or return to the factory, your selected conversation, progress, replies and tool history stay visible. New messages default to the current unit. Follow-ups keep the original conversation’s business scope. Switching units or closing and reopening the panel preserves unsent text, files and references. You can start writing the next message while the previous one sends. Your new edits stay in the draft. Drafts are held in memory until you reload or close the page.

## 3. Review the plan and graph

In **Conflict review**, a Foreman recommendation applies to the current set of candidates. Refresh the case and check the evidence before confirming. A recommendation alone cannot change a release or assign capacity. Review the case again if the candidates change.

In the conversation history, **Completed** applies to one tool call. Check the business run for the overall result. Expand a failed mailbox operation to see its error code when available.

For review before execution, select **Plan mode** before sending the request. Wait for the draft to become ready. Check which files may change, which Machines will run and which external services are needed. Choose **Suggest changes** or **Execute plan**. Follow the execution request in the same conversation.

Open the production unit and inspect the project, Operator, callable Machines, dependencies and delivery criteria. If the Operator has a missing or mismatched Harness, configure its own profile and model. Reference the affected node when asking Foreman to fix a binding. See [concepts](concepts.md) for the distinction between a scheduled step and a tool.

Click `@` at the top left of the production unit’s title to open Foreman chat with a reference to the entire unit added to your current draft. Write your question and send the message when you’re ready.

## 4. Debug before starting downstream work

Expand the business run console and fill in the required parameters. For example, enter a topic such as “spring hikes” directly in the topic field. The console handles JSON formatting. **Debug** and **Start** use the same fields. Review the selected input materials and upstream products.

**Debug** runs only the current production unit. It performs real work, so use test destinations for external actions. Keep the run ID and open its details to inspect each step.

| What you see | What to do |
| --- | --- |
| Queued | Check the runtime and bindings. Dispatch the queued run if needed. |
| Waiting for resources or blocked | Inspect requests, permissions and errors. On the dashboard, you can open **Project resources** unless it shows **No resource requests**. Supply a project secret through its card, or mark a source tool ready after installing it. Check the original run for recovery. |
| Paused | Continue the session on that record. Foreman conversations and business runs have separate pause controls. You can answer questions, grant access and supply credentials while a run is paused. Resuming the run delivers saved answers and keeps unresolved requests waiting. |
| Failed | Reference the failing step when asking Foreman to investigate. Confirm the repair and check previous external effects before retrying. |
| Need to stop | Cancel a queued, running or paused run. Check any data already sent separately. |

## 5. Accept and deliver

In **Assets**, choose **Artifact** to find outputs or **Material** to review inputs. Filters cover all records in the current scope. Changing the filter returns you to the newest page. The counts above the list show total matches and items on the current page.

Open the output and check its contents, project, inputs and production record. For the sample, compare group subtotals and the grand total. Check all parallel steps and the final run status. To include downstream units, inspect the factory links and choose **Start**. Connected units are triggered after the current unit succeeds.

Set the join policy in the link details. It applies to all incoming links for that destination starting with the next launch. By default each successful source run triggers a separate run. For example, two branches feeding one reporting unit produce two reports. To produce a single report, choose whether to wait for all upstream units to succeed or to start as soon as any one succeeds.

Links trigger work. If the destination needs inputs, open its run history, check the source and supply the required parameters or materials to continue. If an upstream run fails, fix it and retry that run to keep the work in the same launch.

Restoring a successful upstream unit from the recycle bin prompts the factory to check pending joins again. If a join requires all sources to succeed and is waiting for input, moving any contributor to the recycle bin temporarily hides the group. Restore all contributors to supply input on the original record.

For external integration, open **Intake and delivery** to configure an ingress route or delivery subscription. Check the destination, events, authentication and signing secret reference. Inspect recent deliveries for status, attempts and response codes, and confirm receipt with the destination. If only delivery failed, check for prior processing before fixing and retrying that delivery.

[Guides](README.md) · [Runtime](runtime.md) · [CLI](cli.md)
