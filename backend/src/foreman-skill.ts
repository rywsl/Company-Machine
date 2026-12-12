import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import foremanMailboxClient from "./foreman-mailbox-client.mjs" with { type: "text" };

export function foremanSkillPrompt(locale: "zh-CN" | "en-US"): string {
  return locale === "en-US"
    ? [
      "Read $MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md and the needed fragment.",
      "With MAO_FOREMAN_MAILBOX, call $MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs, read its receipt, and use management.capabilities and management.help. For a user choice call operator.signal with kind=question, summary, optional detail, options[{value,label}], and optional allow_custom=true when a free-form answer is useful, then stop after accepted. Use project.register, project.secret.request, business.graph and research.*. Mailbox calls are control-plane communication.",
    ].join(" ")
    : [
      "Foreman 专属 skill 索引位于 $MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md，只读取下一步操作所需的分片。",
      "设置 MAO_FOREMAN_MAILBOX 后使用 $MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs，读取同一请求回执，不要自行改写 requestId、operation 或响应路径。management.capabilities 和 management.help 用于发现操作和参数。需要用户选择时使用 operator.signal，参数为 kind=question、summary、可选 detail、options[{value,label}]，需要自由回答时可加 allow_custom=true，收到 accepted 回执后立即结束本轮。project.register、project.secret.request、business.graph 和 research.* 是已登记的操作族，邮箱请求属于控制面通信。",
    ].join(" ");
}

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
    "For a user choice, call `request(\"operator.signal\", { kind: \"question\", summary: \"...\", detail: \"...\", options: [{ value: \"...\", label: \"...\" }] })`. Read the accepted response, stop the current turn and wait for the user's answer. Do not render the choices as a Markdown list.",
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
    "Call `management.capabilities` when the exact operation or parameters are unknown. Use IDs and scopes from the current turn and inspect every response before continuing.",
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
