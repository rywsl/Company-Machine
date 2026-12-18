import { browserCapabilityOperations, sessionBrowserActions, machineBrowserActions } from "./browser-capabilities";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CtlServer } from "./legacy/factoryctl";
import { AttemptBrowserVision } from "./browser-vision";
import { FactoryError } from "./legacy/errors";
import { operatorLoginArguments, operatorLoginOperation } from "./operator-browser-login";
import machineClient from "./operator-machine-client.mjs" with { type: "text" };
import operatorSkill from "../../skills/mao-operator/SKILL.md" with { type: "text" };
import type { PlatformLocale } from "./platform-settings";
import { machineDevelopmentOperations } from "./machine-development";
import type { OperatorTools } from "./operator-tools";
import { operatorSkillOperations, type OperatorSkillMailbox } from "./operator-skills";
import { writeForemanSkill } from "./foreman-skill";

export const platformContractTarget = "/factory/ctl/platform";
export const platformContractEnv = "MAO_PLATFORM_CONTRACT_ROOT";
export const operatorMailboxTarget = "/factory/operator";
export const operatorMailboxEnv = "MAO_OPERATOR_MAILBOX";
export const operatorMachineContract = "Read contract/machines.md when needed. Use declared Machines and approved sessions through the Operator mailbox. When execution.deliveryBy=script, put delivery calls inside the managed program. Native Harness browser and research capabilities remain available.";
export const operatorToolManifestTarget = platformContractTarget + "/tool-manifest.json";
export const operatorToolManifestEnv = "MAO_OPERATOR_TOOL_MANIFEST";

export type PlatformContractRole = "operator" | "foreman" | "script";

export interface OperatorToolManifest {
  mcp: readonly string[];
  services: readonly string[];
}

export function writeOperatorToolManifest(root: string, manifest: OperatorToolManifest): string {
  const directory = resolve(root);
  mkdirSync(directory, { recursive: true, mode: 0o755 });
  const path = join(directory, "tool-manifest.json");
  writeFileSync(path, `${JSON.stringify({ version: 1, mcp: [...manifest.mcp], services: [...manifest.services] })}\n`, { encoding: "utf8", mode: 0o644 });
  return path;
}

const CONTRACTS: Record<string, string> = {
  "machines.md": [
    "# Calling a published Machine",
    "Run bun \"$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs\" operator.task.get without arguments to check execution, inputs, files, receipts, outstanding outputs and primary Machine. Use machine.list with {\"machineId\":\"<primaryMachineId>\"} to query it directly. Follow primary:true. If unavailable, request help using the returned request. Standalone script Operators emit a JSON line with type=mao.signal and its args as top-level fields.",
    "Check execution.nextAction first. When execution.deliveryBy=script, the Agent prepares, starts or repairs the program per contract/skills.md. Only that program may deliver. An outstanding output is work for the program even on its first run. After start or resume is accepted the Agent stops immediately.",
    "The responsible executor produces each required output through the assigned Machine. When multiple output ports share one artifactKind the Machine product must specify portId. Include requiredFiles and preserve input lineage. The platform evaluates numeric criteria against product evidence and sends subjective criteria to the assigned independent review Machine. The executor checks reviews and reads operator.task.get again to confirm receipts and resolve outstanding outputs before reporting completion.",
    "For a registration retry keep machineId, requestId, tool and input unchanged. Check originalAttempt and replayed. For shared tools, productScope caller-project requires a bound Operator project. Use output-only tools for queries.",
    "Run bun \"$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs\" machine.list. Use {\"after\":\"<nextCursor>\"} as the JSON argument for another page.",
    "Use the returned id and usage. Run machine.call for legacy declared tools or machine.exec for direct native commands. machine.exec accepts argv, optional cwd, stdin, env and timeoutMs and returns raw exitCode, stdout and stderr. Run the same client with machine.call and a JSON argument containing machineId, tool when the catalog declares one, input and requestId. Choose a distinct requestId per logical call and reuse it on retry within this unit run. A Machine may create business products internally. The platform records those products and the Operator never emits mao.record.",
    "In a managed Bun program, import { request, script } from the file URL for MAO_PLATFORM_CONTRACT_ROOT/machine.mjs. For a single delivery to the primary Machine prefer script.finish(await script.deliver({tool,input,requestId})). It checks receipts and handles throttling. See contract/skills.md. For multi-step work call await request('operator.task.get') before and after writes, skip receipted effects and catch throttling or timeout errors to return waiting. For code Machines, await request('machine.call',{machineId,tool,input,requestId}) returns {output} plus callId and replay information for registered products.",
    "A Machine receives the platform-verified caller and can maintain shared JSON state across calls.",
    "A Developer with MAO_MACHINE_WORKSPACE may use machine.dev.create, list, status, checkout, commit, branch, history, diff and request. Use a relative workspaceDir for checkout and commit. Commit requires expectedHead from checkout or history, or null for a new branch. Unmatched source paths belong to Foreman. Operator-owned changes return a private revisionId. Changes to Foreman-owned paths remain a draft and create a code change request. Foreman decides it with machine.dev.decide using codeRequestId and approve or reject. Use revisionId with machine.call only for isolated trials. Trial results cannot satisfy production delivery. Foreman controls shared publication, ownership and runtime changes.",
    "A Machine with kind=browser uses an authorized Chrome account. machine.call returns status=completed or status=needs_agent. For needs_agent, keep the original machineId, requestId, input and UnitRun. Use machine.browser.observe to inspect the existing tab, machine.browser.step with a step to continue, then machine.browser.repair with verify to save the observed successful steps as a revision.",
    "When a browser Machine pauses with reason=captcha, solve it from this same Operator attempt. Use machine.browser.captcha with action {type:'scan'} to read the visible challenge, then {type:'look'} for a cropped CAPTCHA image and coordinateSpace. Convert image pixels with cssPerImagePixel (and add origin for a captcha-region image). Use {type:'open'} for a 验证已过期/重新验证 gate, {type:'clickAt'} for point selection, {type:'drag'} for a slider, {type:'fill'} for an image code, and {type:'commit'} for 确认. Repeat scan/look/actions after a failed attempt. Captcha actions are bounded to the visible CAPTCHA area and are not recorded in the recipe.",
    "After the CAPTCHA is gone, resume by calling machine.call again with the same UnitRun, machineId, requestId and input. Do not start a new UnitRun and do not omit input: the platform treats a different UnitRun as a new call and returns BROWSER_MACHINE_CALL_CONFLICT when the original input is missing. When uncertainStep is true, keep the pending business receipt and confirm it before continuing. The platform never escalates to a person automatically.",
    "Use browser.session.captcha with the same action shape when a verified Operator session shows a CAPTCHA. It only acts on the visible challenge area and does not change the login authorization card path.",
    "Steps include {\"type\":\"click\",\"selector\":\"#submit\",\"receipt\":{\"origin\":\"https://service.example\",\"selector\":\"#receipt\"}}, {\"type\":\"fill\",\"selector\":\"#name\",\"input\":\"name\"}, {\"type\":\"press\",\"key\":\"Enter\",\"selector\":\"#name\"}, {\"type\":\"navigate\",\"url\":\"https://service.example/form\"}, and {\"type\":\"waitFor\",\"selector\":\"#ready\"}. A fill step reads the named field from the original input. A verification condition contains origin, selector, and optional pathPrefix and text. Use a business receipt for side effects.",
    'Check browser.session.list first. Reuse an authorized session for the exact origin. Use browser.session.observe with {"sessionId":"<returned id>"} to inspect its tab. Use browser.session.step with sessionId and an action to navigate within the approved site, click, fill with text, press a key, wait for a selector, or read visible text.',
    'When login is required and no working authorized session exists, immediately call browser.authorization.request with {"name":"SITE_BROWSER","entry":"https://example.org/login","purpose":"Read the requested results"}. Use the real site, a stable ASCII binding name and a clean HTTPS URL without query or fragment. If an additional Machine grant is required include machineId. Stop on acceptance. The platform opens a login card directly. On resume use browser.session.list. Never ask for cookies, QR contents or credentials in text.',
    'If the response has status=available, use its sessionId now. If that session still shows the login page, repeat the request with reauthorize:true and a new requestId. Reuse the same requestId on transport retries.',
    "Call browser.session.capabilities with sessionId from browser.session.list, or machine.browser.capabilities with machineId. Follow the returned actions and required fields. For a paused Machine keep requestId and input from machine.call.",
    "Session operations: " + [...sessionBrowserActions].join(", "),
    "Machine operations: " + [...machineBrowserActions].join(", "),
    "Import browserPage from machine.mjs. Use browserPage({sessionId}) for an authorized session or browserPage({machineId,requestId,input}) for a paused Machine. The page supports capabilities(), step(action), snapshot(), evaluate(expression), waitFor(selector,{timeoutMs}), screenshot() and watch(handler).",
    "page.batch(actions) runs 1 to 16 actions on the same target and returns {results,durationsMs,durationMs}. Dispatch window 30s, results up to 768 KiB. Include {type:'snapshot'} or {type:'script',expression} where useful. Keep the correct session or Machine step shape and receipts. Batches stop on errors. Check receipts before repeating any uncertain write.",
    "For research, call browser.research.open with a public HTTPS url and optionally accountId from factory.resources when a logged-in workbench account is required. Use the returned sessionId with browser.research.observe, browser.research.step and browser.research.screenshot. Supported steps include the common actions plus CDP and script commands within the public origin scope. Close the session with browser.research.close when finished. Research reuses the Browser Workbench Chrome instance and selected account profile, while its tab remains protected by an Operator lease.",
    "For a native-resolution image, pass screenshot:true to browser.session.observe or machine.browser.observe. Read attachment.path relative to MAO_OPERATOR_MAILBOX. Images are private to this attempt. The response also includes coordinateSpace for full-viewport screenshots.",
    "Import mountVisualWatcher from machine.mjs in your sandbox. Pass {sessionId} or {machineId,requestId,input}, and your own async handler. The handler receives {screenshot,notify,request,watchId,sequence}. It may load code from a mounted version of a project, retain state, inspect the image, or call a granted Machine. screenshot() returns a local PNG path. notify(message) writes a private notice for the Operator. Use watch.notices({signal}) to receive notifications and await watch.close() to detach.",
    "Programs in any language can call browser.session.watch or machine.browser.watch. Wait for a change using browser.watch.next with watchId and after (initially 0); pass the returned seq in the next wait. browser.watch.nextNotice uses an independent notice cursor. Use browser.watch.frame, browser.watch.notify and browser.watch.unmount for the same watchId. The per-attempt files are also available to native directory watchers.",
  ].join("\n"),
  "tools.md": [
    "# Basic Operator tools",
    "",
    "Use the mounted project and Bun first. Run bun \"$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs\" tool.list to discover this attempt's tools and runtime. When Bun is unavailable, report that capability and its execution environment to the Foreman.",
    "The projects field lists package scripts and CLI entry points in mounted sources, with the working directory, package version and source revision when known. Use the listed argv from its cwd when it matches the task. If a specialized existing tool is needed, explain the missing capability in the run.",
    "Business output files belong to a Machine. Do not write MAO_OPERATOR_OUTPUT_DIR, submit staged product files, or emit mao.record.",
    "Use a published Machine for business capabilities. Keep the Operator focused on selecting a tool, passing input, handling signals and checking the Machine result.",
  ].join("\n"),
  "skills.md": operatorSkill.trimEnd(),
  "message-port.md": [
    "# Operator message port",
    "",
    "Use the platform mailbox to report a capability boundary, missing resource, permission request, failure or completed result.",
    "Use `factoryctl ask --summary TEXT [--kind KIND] [--detail-file PATH]` when the factoryctl command is available.",
    'Call operator.signal with {"kind":"question","summary":"Choose a currency","requestId":"invoice-currency","options":[{"value":"USD","label":"USD"}]}. Use a unique requestId per logical request and reuse it on transport retries. Stop after the waiting request is accepted.',
    "Standalone script Operators may emit mao.signal and Harness sessions may emit mao.operator_signal with the same fields. Managed programs started by operator.script.start use the mailbox and script.finish per skills.md. A question blocks by default. Use requires_action:false for an informational notice.",
    "For throttling or transient failures, checkpoint and return waiting with a reason and any known resumeAt. If recovery fails, send operator.signal with kind=blocked and the execution reason to the Foreman. Never turn operational retries into user questions.",
    "The Foreman receives the message as a durable business event and decides whether to retry, reconfigure or restart the unit.",
    "Use permissionFeedback in the task or script input to inspect permission decisions for this unit run. Follow nextStep and revise the request only when existing permissions are insufficient.",
    "Keep summaries human-readable. Use references for files and records. Never include secret values.",
  ].join("\n"),
  "records.md": [
    "# Records and materials",
    "",
    "Every produced record is a human-readable material or artifact with a stable reference.",
    "Files are represented by references, paths and digests. File contents stay in the managed workspace or CAS.",
  ].join("\n"),
  "resources.md": [
    "# Resources",
    "",
    "For website login use browser.authorization.request as documented in machines.md. Scripts can also emit mao.signal with kind=resource_request and browserAuthorization containing name, entry and purpose. Report other missing credentials, tools and permissions through the Operator message port.",
    "A request becomes a durable Foreman task. Do not place secret values in messages, files or logs.",
    "Foreman uses business.permission.grant when approving an Operator request and business.permission.respond with reason and nextStep when returning it for revision or denying it.",
  ].join("\n"),
  "runtime.md": [
    "# Runtime control",
    "",
    "The Foreman is the factory's highest operational administrator. It owns diagnosis, repair and business verification, including for the MAO control plane.",
    "The authenticated turn and registered grants determine available operations. Record the reason and affected scope of a runtime change. Constitutional amendments require human initiation and signature.",
    "Describe the required capability and the affected reference when a runtime change is needed.",
  ].join("\n"),
  "business-graph.md": [
    "# Business graph",
    "",
    "The Foreman connects production units on the factory canvas with factory.link.connect. Use factory.links to find both unit IDs and pass sourceSystemId followed by targetSystemId in execution order. Use factory.link.disconnect to remove the arrow.",
    "For business.run, mode=debug executes the selected production unit alone. With mode=start, its successful completion starts each directly connected downstream unit.",
    "Keep the production line at the business level. Represent a coherent open-source project and its tools as one Machine.",
    "The Machine and its Operator own internal tool ordering, retries and process details. Do not expand those details into extra business nodes.",
    "Artifacts and materials are human-readable records with stable references. Files are attached by reference and digest.",
  ].join("\n"),
  "feedback.md": [
    "# Artifact feedback",
    "",
    "When a person references an unsatisfactory artifact or material, the Foreman may retry the run, create an improvement run, patch a Machine or patch an Operator.",
    "A patch records its target, reason, scope and revision. Keep the visible business Machine and Operator identity stable while their internal revisions change.",
  ].join("\n"),
  "paths.md": [
    "# Paths and mounts",
    "",
    "Platform contract files are read from MAO_PLATFORM_CONTRACT_ROOT.",
    "When present, MAO_OPERATOR_TOOL_MANIFEST points to the Foreman-approved MCP and Service tool manifest.",
    "Operator messages use MAO_OPERATOR_MAILBOX. Project documentation remains project input.",
    "Do not write platform contract files or access paths outside the declared workspace and mounts.",
  ].join("\n"),
};

export function writePlatformContract(root: string, role: PlatformContractRole, locale: PlatformLocale = "zh-CN"): string {
  const directory = resolve(root);
  const contract = join(directory, "contract");
  mkdirSync(contract, { recursive: true, mode: 0o755 });
  const agents = locale === "en-US" ? [
    "# MAO platform role",
    "",
    `You are operating as the ${role} role inside the MAO platform.`,
    "The official Harness default prompt and native capabilities remain active. This MAO file supplements them.",
    role === "operator" || role === "script"
      ? "The Foreman is the highest business authority. Report capability boundaries to the Foreman and continue when the Foreman resolves them."
      : "As the highest operational administrator for this factory, you own diagnosis, repair and verification. Request specific missing resources through registered channels and retain responsibility for follow-up.",
    "Use the topic files under contract/ only when their subject is needed.",
    "For a user request, use the mounted platform mailbox or declared business API first. Do not search the host or container for undocumented entry points.",
    "Do not run broad environment discovery such as find /, ps, env dumps, shell-history searches or recursive scans outside the declared workspace and mounts.",
    "Read only the contract topic needed for the next business operation, then perform that operation and inspect its response before continuing.",
    "The platform contract is authoritative for the role. Project AGENTS.md and project documentation describe project code and remain separate input.",
    "Never place credentials or secret values in messages, records, events or logs.",
    "",
  ].join("\n") : [
    "# MAO platform role",
    "",
    `You are operating as the ${role} role inside the MAO platform.`,
    "官方 Harness 默认提示词和原生能力继续生效，本文件只补充 MAO 角色边界。",
    role === "operator" || role === "script"
      ? "The Foreman is the highest business authority. Report capability boundaries to the Foreman and continue when the Foreman resolves them."
      : "你是本工厂的最高运营管理员，负责诊断、修复和验证。通过已登记的入口索取具体缺失资源，并继续跟进故障。",
    "Use the topic files under contract/ only when their subject is needed.",
    "For a user request, use the mounted platform mailbox or declared business API first. Do not search the host or container for undocumented entry points.",
    "Do not run broad environment discovery such as find /, ps, env dumps, shell-history searches or recursive scans outside the declared workspace and mounts.",
    "Read only the contract topic needed for the next business operation, then perform that operation and inspect its response before continuing.",
    "The platform contract is authoritative for the role. Project AGENTS.md and project documentation describe project code and remain separate input.",
    "Never place credentials or secret values in messages, records, events or logs.",
    "",
  ].join("\n");
  writeFileSync(join(directory, "AGENTS.md"), agents, { encoding: "utf8", mode: 0o644 });
  if (role !== "foreman") writeFileSync(join(directory, "machine.mjs"), machineClient, { encoding: "utf8", mode: 0o644 });
  for (const [name, contents] of Object.entries(CONTRACTS)) writeFileSync(join(contract, name), contents + "\n", { encoding: "utf8", mode: 0o644 });
  if (role === "foreman") writeForemanSkill(directory);
  return directory;
}

export interface OperatorMailbox {
  root: string;
  server: CtlServer;
  handoff(): Promise<string>;
  stop(): Promise<void>;
  remove(): void;
}

// Consult only the invoking Operator's grant-filtered sessions. A matching name alone
// must never carry an account to a different site.
async function reusableLogin(machines: (op:string,args:Record<string,unknown>,id:string)=>Promise<unknown>,
  id:string, name:string, origin:string) {
  let after = "";
  try {
    for (;;) {
      const page = await machines("browser.session.list", {after}, id) as {
        items: {id:string;name:string;origin:string}[]; nextCursor?:string | null;
      };
      const match = page.items.find(item => item.name === name && item.origin === origin);
      if (match) return match.id;
      if (!page.nextCursor || page.nextCursor <= after) return;
      after = page.nextCursor;
    }
  } catch (error) {
    if (!(error instanceof FactoryError && ["AUTHORED_MACHINE_UNAVAILABLE","BROWSER_SESSION_UNAVAILABLE"].includes(error.code))) throw error;
  }
}

/** Creates the per-attempt mailbox shared by script and official Harness Operators. */
export function openOperatorMailbox(onSignal?: (args: Record<string, unknown>) => void | Promise<void>,
  machines?: (op: string, args: Record<string, unknown>, id: string, vision?:AttemptBrowserVision) => Promise<unknown>,
  tools?: OperatorTools, skills?: OperatorSkillMailbox, afterSignal?: () => void): OperatorMailbox {
  const root = mkdtempSync(join(tmpdir(), "mao-operator-"));
  mkdirSync(join(root, "requests"), { recursive: true, mode: 0o1777 });
  chmodSync(join(root, "requests"), 0o1777);
  mkdirSync(join(root, "responses"), { recursive: true, mode: 0o755 });
  const vision = new AttemptBrowserVision(root);
  let active = true;
  let scriptMailbox: OperatorMailbox | undefined;
  const server = new CtlServer(root, {
    handle: async ({ id, op, args }) => {
      if (active && skills && operatorSkillOperations.has(op)) {
        try {
          return { id, ok: true, result: await skills(op, args), error: null };
        } catch (error) {
          const code = error instanceof Error && /^OPERATOR_SKILL_[A-Z_]+$/.test(error.message) ? error.message : "OPERATOR_SKILL_UNAVAILABLE";
          return { id, ok: false, result: null, error: { code, message: code === "OPERATOR_SKILL_FILES_INVALID"
            ? "请提供 1 到 12 个不重复的 {path,content} 文件。路径使用 SKILL.md 或小写相对路径，内容非空且合计不超过 200000 字节。"
            : "无法完成本次工位技能操作" } };
        }
      }
      if (active && tools && (op === "tool.list" || op === "tool.html.print")) {
        try {
          return { id, ok: true, result: await tools.handle(op, args), error: null };
        } catch (error) {
          if (!(error instanceof FactoryError)) throw error;
          return { id, ok: false, result: null, error: { code: error.code, message: error.message } };
        }
      }
      if (active && machines && (machineDevelopmentOperations.has(op) || ["operator.task.get", "machine.list", "machine.call", "machine.exec", "machine.browser.observe", "machine.browser.step", "machine.browser.repair",
        "operator.script.start", "operator.script.status", "operator.script.logs", "operator.script.result", "operator.script.resume", "operator.script.pause",
        "operator.script.stop", "operator.script.progress", "operator.script.checkpoint", "operator.script.put", "operator.script.get",
        "machine.browser.watch", "machine.browser.captcha", "browser.session.list", "browser.session.observe", "browser.session.step","browser.session.watch", "browser.session.captcha",
        "browser.research.open", "browser.research.observe", "browser.research.step", "browser.research.screenshot", "browser.research.close",
        "browser.watch.next","browser.watch.nextNotice","browser.watch.frame","browser.watch.notify","browser.watch.unmount"].includes(op)
        || browserCapabilityOperations.has(op) || sessionBrowserActions.has(op) || machineBrowserActions.has(op))) {
        try {
          return { id, ok: true, result: await machines(op, args, id, vision), error: null };
        } catch (error) {
          if (op.startsWith("operator.script.") && error instanceof Error && /^OPERATOR_SKILL_[A-Z_]+$/.test(error.message)) {
            return { id, ok: false, result: null, error: { code: error.message, message: "请检查本次工位固定的技能版本、已保存的程序和入口" } };
          }
          if (!(error instanceof FactoryError)) throw error;
          const hint = error.detail.resumeAt;
          const resumeAt = typeof hint === "string" && Number.isFinite(Date.parse(hint)) ? new Date(hint).toISOString() : undefined;
          return { id, ok: false, result: null, error: { code: error.code, message: error.message, resumeAt } };
        }
      }
      if (!active || (op !== "operator.signal" && op !== operatorLoginOperation) || !onSignal) return { id, ok: false, result: null, error: { code: "OPERATOR_MAILBOX_INVALID", message: "工位不支持此操作" } };
      try {
        if (op === operatorLoginOperation && machines) {
          const login = operatorLoginArguments(args);
          if (!login.reauthorize && !login.machineId) {
            const session = await reusableLogin(machines, id, login.name, new URL(login.entry).origin);
            if (session) return { id, ok:true, result:{ status:"available", sessionId:session }, error:null };
          }
        }
        await onSignal(op === operatorLoginOperation ? { kind: "resource_request", browserAuthorization: args } : args);
      } catch (error) {
        if (error instanceof FactoryError) return { id, ok: false, result: null, error: { code: error.code, message: error.message } };
        const code = error instanceof Error && /^(operator-signal-claim-lost|permission-request-already-answered|operator-signal-already-answered|foreman-action-cancelled)$/.test(error.message)
          ? error.message : "OPERATOR_SIGNAL_UNCOMMITTED";
        return { id, ok: false, result: null, error: { code, message: code === "OPERATOR_SIGNAL_UNCOMMITTED" ? "Signal not committed. Retry with the same requestId." : code } };
      }
      return { id, ok: true, result: op === operatorLoginOperation
        ? { accepted:true, status:"waiting_human" } : { accepted: true, signal_id: id }, error: null };
    },
  }, { responseMode: 0o644, waitOperations:["browser.watch.next","browser.watch.nextNotice"],
    afterResponse: (command, response) => {
      if (response.ok && (command.op === "operator.signal" || [operatorLoginOperation, "operator.script.start", "operator.script.resume"].includes(command.op) &&
          (response.result as {accepted?:boolean})?.accepted)) afterSignal?.();
    },
  });
  server.start();
  return {
    root,
    server,
    // Requests left in the Harness queue must never acquire the running program's delivery rights.
    async handoff() {
      active = false;
      vision.close();
      await server.stop();
      scriptMailbox ??= openOperatorMailbox(onSignal, machines, tools, skills, afterSignal);
      return scriptMailbox.root;
    },
    stop: async () => { active = false; tools?.close(); vision.close(); await scriptMailbox?.stop(); await server.stop(); },
    remove: () => { scriptMailbox?.remove(); tools?.close(); vision.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); },
  };
}
