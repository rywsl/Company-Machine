import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import foremanMailboxClient from "./foreman-mailbox-client.mjs" with { type: "text" };

export function foremanSkillPrompt(locale: "zh-CN" | "en-US"): string {
  return locale === "en-US"
    ? [
      "Read $MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md.",
      "With MAO_FOREMAN_MAILBOX use $MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs. Read receipts. Keep IDs, operations and paths. See management.capabilities and management.help. Use operator.signal for choices or, only if local files are needed, kind=question input=project_upload and summary. Stop when paused. Read business.architecture/units. Mailbox calls are control-plane communication. Use business.graph/project.secret.request.",
    ].join(" ")
    : [
      "Skill: $MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md；只读下一步所需分片。",
      "设置 MAO_FOREMAN_MAILBOX 后用 $MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs，读回执，不改 requestId、operation、路径。用 management.capabilities 和 management.help 发现操作；选择用 operator.signal，accepted 后停轮。先读 business.architecture/units，不以 Operator 数量认定单元。邮箱请求是控制面通信；业务图用 business.graph，项目资源用 project.secret.request。",
      "先了解搭建目标。仅当需要用户本地项目时调用 operator.signal，提交 kind=question、input=project_upload 和说明用途的 summary，暂停等待上传。已有仓库链接或纯需求可直接继续。",
    ].join(" ");
}

export const foremanRunInputGuidance = "Give each manual value its own scalar port in systemInputs and the matching unit inputs (schema.type=string for text). Use inputMode=manual for form fields and inputMode=material only for selected materials. Compare the preview parameters and materialInputs with the requested inputs. After publishing business.graph, read business.run.parameters and check the returned parameters for each expected key, type and required flag before reporting manual entry is available. If fields differ, correct the contract and recheck. An empty parameters list with declared=true proves neither manual entry nor fulfillment of required materials.";

export const foremanAutomationGuidance = {
  "zh-CN": "可参数化的重复工作若只需 Agent 启动和处理异常，优先声明 automation.preferredMode=hybrid、deterministicInput=true，省略 agentOnlyReason，由程序执行并交付。每次执行都需要独立判断时，优先声明 preferredMode=agent，在 agentOnlyReason 说明原因。",
  "en-US": "For parameterized repeatable work where an Agent only launches and handles exceptions, prefer automation.preferredMode=hybrid with deterministicInput=true and omit agentOnlyReason. The program executes and delivers. When each run requires judgment, prefer preferredMode=agent and explain why in agentOnlyReason.",
};

const fragments: Record<string, string> = {
  "mailbox.md": [
    "# Foreman mailbox protocol",
    "",
    "Use the mounted helper at `$MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs` when `MAO_FOREMAN_MAILBOX` is set.",
    "Call `request(op, args)` from the helper, or run `bun $MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs <op> '<json-args>'`.",
    "The helper writes `$MAO_FOREMAN_MAILBOX/requests/<id>.json` atomically and waits for `$MAO_FOREMAN_MAILBOX/responses/<id>.json`.",
    "The request JSON fields are exactly `{\"id\":\"r-<32 lowercase hex>\",\"op\":\"<registered operation>\",\"args\":{}}`. The filename stem and `id` must match.",
    "Use `id`, never `requestId`. Use `op`, never `operation`. `args` is always an object.",
    "A response is `{id,ok,result,error}`. Read the response before the next dependent operation. An error response is authoritative and includes a stable error code.",
    "For `foreman.diagnostics.get`, call `request(\"foreman.diagnostics.get\", {})`. For unknown operations, call `request(\"management.capabilities\", {})` first.",
    "For an Operator question, use business.question.answer with signalId and value only for a confirmed decision. To ask the user, send operator.signal with the original signalId, options and allowCustomInput. Give each new question its own requestId and reuse that ID only for retries. If paused=false read the returned answer and continue.",
    "For a user choice, call `request(\"operator.signal\", { kind: \"question\", summary: \"...\", detail: \"...\", options: [{ value: \"...\", label: \"...\" }] })`. Read the accepted response, stop the current turn and wait for the user's answer. Do not render the choices as a Markdown list.",
    "Start with the user's goal. Use a supplied repository or requirements directly. Only when local project files are needed, call `request(\"operator.signal\", { kind: \"question\", input: \"project_upload\", summary: \"Explain why the files are needed\", requestId: \"local-source\" })`. Omit options, signalId and decisionKey. Stop when paused. Use the supplied source directory on resume. Upload never grants execution approval.",
    "Keep one request ID per logical call and do not retry a write whose response is unknown. Use a new request ID only for a new logical call.",
  ].join("\n"),
  "diagnostics.md": [
    "# Foreman diagnostics",
    "",
    "Read this file when a Harness tool, mailbox operation or external research call fails.",
    "Call `foreman.diagnostics.get` with an empty object. Use its receipts to distinguish Harness review, MAO mailbox denial and ordinary tool failure.",
    "Do not infer a successful operation from a process exit code or from a missing response file.",
  ].join("\n"),
  "research.md": [
    "# Foreman research",
    "",
    "Read this file before `research.fetch`, `research.search` or `research.browser.*`.",
    "For `research.browser.open`, pass a plain HTTPS URL. `accountId` is optional. Omit it for an anonymous browser profile. When a logged-in profile is required, read `factory.resources` and pass the matching `browser_account` resourceId.",
    "Use `bun $MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs research.browser.open '{\"url\":\"https://example.com\"}'` or the helper API. Do not send a Markdown link or invoke the operation through an unrelated CLI.",
    "Use the registered research operation through the mailbox helper. Preserve the source, status, error code, retryability and fallback path from each response.",
    "When a source fails, follow the returned fallback path. A non-retryable error requires corrected arguments before another call. Do not treat a source failure as a completed research result.",
  ].join("\n"),
  "business.md": [
    "# Foreman business operations",
    "",
    "Read this file before business graph, run, artifact, resource or Machine operations.",
    "An Operator execution fault is yours to resolve. Check its cause, attempted fixes, dependencies and checkpoint. Respect retry timing. Use business.run.wait_external for a deferred check or business.run.retry when the cause is resolved. Keep an unresolved fault open with evidence. Never turn throttling, timeouts, failed retries or unavailable dependencies into a user question or an authorization request.",
    "Call `management.capabilities` when the exact operation or parameters are unknown. Use IDs and scopes from the current turn and inspect every response before continuing.",
    "After a primary Machine repair, compare frozenPrimaryMachineId from business.run.show with primaryMachineId in business.architecture. If the binding changed, use business.run.rebuild in the original fault or Machine request turn, or in the original login request turn after the matching web authorization is confirmed. Pass only systemId, runId, unitRunId and attempt. MAO reuses the original inputs and links one replacement run to that attempt. Never force resource resolution, override inputs or start another run to bypass replay safeguards. On RUN_REBUILD_UNSAFE stop and report the risk.",
    "After business.run.retry or business.run.rebuild is accepted, return control to MAO and wait for the next event. Do not poll business.run.show in a loop. Handle the next signal in its own turn. A scheduling receipt does not establish business acceptance.",
    "For a named Codex profile missing credentials on a custom endpoint, MAO already issues a dedicated credential card and wakes the turn on reply. Verify the dispatched profileId and credential or delegation readiness before business.run.retry on the original fault. Avoid business.action.retry or a new run. For a separate platform.credential.prompt, always pass the dispatched profileId. Website login uses browser authorization.",
    "An Operator browser.authorization.request already creates the user card. Wait for sign-in and handle any additional Machine request using its own binding name and resourceId. Do not issue a second card for that signal.",
    "For a login request, check for an existing authorization card first. Use factory.resources to locate an appropriate authorized browser_account. To fulfill the current resource request with it, use business.resource.resolve with the original signalId, requested binding name, kind=browser_account and resourceId. Never substitute a display name.",
    "When the login requires the user and no card exists, call browser.authorization.start in the original resource turn with projectId, signalId, name, accountId and mode=web, including for QR login. Supply the official HTTPS entry and an accountName for a new account. Use management.help for mode-specific fields. Check cardId, then wait for the event. Keep cookies and login codes out of the mailbox. Treat Machine readiness as a separate check.",
    "A business system is a container of production units. Define units by material and artifact value: if a generated result has archival, phase, reuse, or branching value in the target system, especially if the same downstream branch may later produce a different result, register it as an artifact and make it a unit boundary instead of an internal loop. Only tightly coupled micro-steps with no independent material/artifact, retry or replacement value belong inside the Machine; each unit has one primary Operator and one primary Machine; every new declaration must explicitly provide retryBoundary=unit, archivePolicy=retain|supersede and automation.preferredMode/replacementMode/replaceable/deterministicInput.",
    "Minimize AI Operators: first reuse an existing script/program, then build the smallest deterministic script/program that can satisfy the value contract. Use one AI agent for launch, exceptions and judgment at a material/artifact boundary; never add agents for orchestration, approval or to compensate for unclear contracts, and do not merge or split units just to manipulate agent counts. If an AI agent bootstraps a unit, declare replacementMode=script or program and keep machine-readable inputs, outputs, acceptance and lineage stable so the employee can be replaced. The first successful run is usable business; do not call it a framework or MVP. Read business.architecture and business.units. In a project execution turn, use business.operator.ensure for missing production stages. Preview all units, ports and conversions together with business.architecture.validate. Check valid=true, then submit architecture via business.graph with expectedRevision from the preview baseRevision. Use business.unit.declare or business.conversion.register individually only for independent changes. After commit, configure business.script.update or authorized business.bind. Register real inputs via business.material.register. Delivery needs Machine proof, never substitute business.artifact.record. Use business.run only within your scope and check each receipt. Missing contracts are hard errors, while suspected under-decomposition is a warning.",
    foremanAutomationGuidance["en-US"],
    foremanRunInputGuidance,
    "Keep business writes within the active turn grant. Plan mode permits capability discovery and reads, while business writes require the current execution boundary.",
  ].join("\n"),
};

const index = [
  "# Foreman skill index",
  "",
  "This is the Foreman's on-demand platform skill. Keep the main prompt short and read only the fragment needed for the next operation.",
  "",
  "- `foreman/mailbox.md` for the exact request and response protocol",
  "- `foreman/diagnostics.md` after a tool or mailbox failure",
  "- `foreman/research.md` before external research",
  "- `foreman/business.md` before business or Machine operations",
  "",
  "The official Harness prompt and native tools remain active. The fragments supplement the current Foreman scope, authorization and receipt rules.",
].join("\n");

export const foremanSkillFiles = { index, fragments } as const;

export function writeForemanSkill(root: string): string {
  const directory = resolve(root);
  const skillDirectory = join(directory, "contract", "foreman");
  mkdirSync(skillDirectory, { recursive: true, mode: 0o755 });
  writeFileSync(join(skillDirectory, "index.md"), `${index}\n`, { encoding: "utf8", mode: 0o644 });
  for (const [name, contents] of Object.entries(fragments)) {
    writeFileSync(join(skillDirectory, name), `${contents}\n`, { encoding: "utf8", mode: 0o644 });
  }
  writeFileSync(join(directory, "foreman-mailbox.mjs"), foremanMailboxClient, { encoding: "utf8", mode: 0o644 });
  return directory;
}
