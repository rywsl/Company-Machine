import { browserCapabilityOperations, sessionBrowserActions, machineBrowserActions } from "./browser-capabilities";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CtlServer } from "./legacy/factoryctl";
import { AttemptBrowserVision } from "./browser-vision";
import { FactoryError } from "./legacy/errors";
import { operatorLoginArguments, operatorLoginOperation } from "./operator-browser-login";
import insideClient from "./inside-client.mjs" with { type: "text" };
import machineClient from "./operator-machine-client.mjs" with { type: "text" };
import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { prompts, renderPrompt, type PromptLibrary } from "./prompt-library";
import { machineDevelopmentOperations } from "./machine-development";
import type { OperatorTools } from "./operator-tools";
import { operatorSkillOperations, type OperatorSkillMailbox } from "./operator-skills";
import { foremanSkillIds, writeForemanSkill } from "./foreman-skill";

export const platformContractTarget = "/factory/ctl/platform";
export const platformContractEnv = "MAO_PLATFORM_CONTRACT_ROOT";
export const operatorMailboxTarget = "/factory/operator";
export const operatorMailboxEnv = "MAO_OPERATOR_MAILBOX";
export function operatorMachineContract(locale: PlatformLocale): string {
  return renderPrompt("capability.machine-pointer", locale);
}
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

const commonPromptIds = {
  "AGENTS.md": "capability.agents",
  "contract/machines.md": "capability.machines",
  "contract/tools.md": "capability.tools",
  "contract/skills.md": "capability.operator-skill",
  "contract/message-port.md": "capability.message-port",
  "contract/records.md": "capability.records",
  "contract/resources.md": "capability.resources",
  "contract/runtime.md": "capability.runtime",
  "contract/business-graph.md": "capability.business-graph",
  "contract/feedback.md": "capability.feedback",
  "contract/paths.md": "capability.paths",
};

export function platformPromptIds(role: PlatformContractRole): Record<string, string> {
  return role === "foreman" ? { ...commonPromptIds, ...foremanSkillIds } : { ...commonPromptIds };
}

export function platformAuthorityId(role: PlatformContractRole): string {
  return role === "foreman" ? "capability.agent-foreman" : "capability.agent-operator";
}

// Production and offline evaluation share the same content, including dynamic browser verbs.
export function platformPromptFiles(role: PlatformContractRole, locale: PlatformLocale, library: PromptLibrary = prompts): Record<string, string> {
  const values = {
    role, authority: library.render(platformAuthorityId(role), locale),
    sessionActions: [...sessionBrowserActions].join(", "),
    machineActions: [...machineBrowserActions].join(", "),
  };
  return Object.fromEntries(Object.entries(platformPromptIds(role)).map(([file, id]) => [file, library.render(id, locale, values) + "\n"]));
}

export function writePlatformContract(root: string, role: PlatformContractRole, locale: PlatformLocale = getActivePlatformSettings().promptLocale): string {
  const directory = resolve(root);
  const files = platformPromptFiles(role, locale);
  mkdirSync(join(directory, "contract"), { recursive: true, mode: 0o755 });
  for (const file of Object.keys(commonPromptIds)) {
    writeFileSync(join(directory, file), files[file], { encoding: "utf8", mode: 0o644 });
  }
  if (role === "foreman") writeForemanSkill(directory, locale, files);
  else {
    writeFileSync(join(directory, "machine.mjs"), machineClient, { encoding: "utf8", mode: 0o644 });
    writeFileSync(join(directory, "mcp2cli.mjs"), insideClient, { encoding: "utf8", mode: 0o644 });
  }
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
  id:string, name:string, origin:string, reauthorize = false) {
  let after = "";
  try {
    for (;;) {
      const page = await machines("browser.session.list", {after}, id) as {
        items: {id:string;name:string;origin:string;recoverable?:boolean;healthRuleConfigured?:boolean;health?:{state:string}}[]; nextCursor?:string | null;
      };
      const match = page.items.find(item => item.name === name && item.origin === origin);
      if (match) {
        // A missing dedicated slot or a sleeping browser calls for observation, not another login card.
        // A reachable tab can still be showing a real sign-in form, so honor explicit reauthorization there.
        const state = match.health?.state;
        if (reauthorize && !match.recoverable && state !== "dormant" && state !== "unknown"
          && (state !== "verified" || match.healthRuleConfigured)) return;
        return match.id;
      }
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
  tools?: OperatorTools, skills?: OperatorSkillMailbox, afterSignal?: () => void,
  locale: PlatformLocale = getActivePlatformSettings().promptLocale, available?: () => boolean): OperatorMailbox {
  const root = mkdtempSync(join(tmpdir(), "mao-operator-"));
  mkdirSync(join(root, "requests"), { recursive: true, mode: 0o1777 });
  chmodSync(join(root, "requests"), 0o1777);
  mkdirSync(join(root, "responses"), { recursive: true, mode: 0o755 });
  const vision = new AttemptBrowserVision(root);
  let active = true;
  let scriptMailbox: OperatorMailbox | undefined;
  const server = new CtlServer(root, {
    handle: async ({ id, op, args }) => {
      if (active && available && !available()) return { id, ok: false, result: null,
        error: { code: "MCU_AGENT_WAITING", message: "工位正在等待感知事件或原会话确认" } };
      if (active && skills && operatorSkillOperations.has(op)) {
        try {
          return { id, ok: true, result: await skills(op, args), error: null };
        } catch (error) {
          const code = error instanceof Error && /^OPERATOR_SKILL_[A-Z_]+$/.test(error.message) ? error.message : "OPERATOR_SKILL_UNAVAILABLE";
          const files = code === "OPERATOR_SKILL_FILES_INVALID" || code === "OPERATOR_SKILL_SYNTAX_INVALID";
          return { id, ok: false, result: null, error: { code, message: renderPrompt(
            files ? "capability.error-skill-files" : "capability.error-skill", locale) } };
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
        "a2a.list", "a2a.send", "a2a.get", "a2a.review",
        "operator.script.start", "operator.script.status", "operator.script.logs", "operator.script.result", "operator.script.resume", "operator.script.pause",
        "operator.script.stop", "operator.script.progress", "operator.script.checkpoint", "operator.script.put", "operator.script.get",
        "desktop.observe", "desktop.annotate", "capability.list", "capability.describe", "capability.call", "capability.cancel",
        "capability.resource.list", "capability.resource.read", "capability.resource.subscribe", "capability.resource.unsubscribe",
        "capability.prompt.list", "capability.prompt.get",
        "mcu.perception.start", "mcu.perception.update", "mcu.perception.status", "mcu.perception.stop",
        "mcu.perception.pause", "mcu.perception.resume", "mcu.observe", "mcu.correct", "mcu.watch", "mcu.events.read", "mcu.events.ack",
        "mcu.execute", "mcu.executeAsync", "mcu.execution.status", "mcu.execution.interrupt", "mcu.recover", "mcu.experience",
        "machine.browser.watch", "machine.browser.captcha", "browser.operator", "browser.session.list", "browser.session.observe", "browser.session.step","browser.session.watch", "browser.session.captcha",
        "browser.research.open", "browser.research.observe", "browser.research.step", "browser.research.screenshot", "browser.research.close",
        "browser.watch.next","browser.watch.nextNotice","browser.watch.frame","browser.watch.notify","browser.watch.unmount"].includes(op)
        || browserCapabilityOperations.has(op) || sessionBrowserActions.has(op) || machineBrowserActions.has(op))) {
        try {
          return { id, ok: true, result: await machines(op, args, id, vision), error: null };
        } catch (error) {
          if (op.startsWith("operator.script.") && error instanceof Error && /^OPERATOR_SKILL_[A-Z_]+$/.test(error.message)) {
            const feedback = error.message === "OPERATOR_SKILL_SYNTAX_INVALID" ? "capability.error-skill-files" : "capability.error-skill-entry";
            return { id, ok: false, result: null, error: { code: error.message, message: renderPrompt(feedback, locale) } };
          }
          if (!(error instanceof FactoryError)) throw error;
          const hint = error.detail.resumeAt;
          const resumeAt = typeof hint === "string" && Number.isFinite(Date.parse(hint)) ? new Date(hint).toISOString() : undefined;
          return { id, ok: false, result: null, error: { code: error.code, message: error.message, resumeAt } };
        }
      }
      if (!active || (op !== "operator.signal" && op !== operatorLoginOperation) || !onSignal) return { id, ok: false, result: null, error: { code: "OPERATOR_MAILBOX_INVALID", message: renderPrompt("capability.error-mailbox", locale) } };
      try {
        if (op === operatorLoginOperation && machines) {
          const login = operatorLoginArguments(args);
          if (!login.machineId) {
            const session = await reusableLogin(machines, id, login.name, new URL(login.entry).origin, login.reauthorize);
            if (session) return { id, ok:true, result:{ status:"available", sessionId:session }, error:null };
          }
        }
        await onSignal(op === operatorLoginOperation ? { kind: "resource_request", browserAuthorization: args } : args);
      } catch (error) {
        if (error instanceof FactoryError) return { id, ok: false, result: null, error: { code: error.code, message: error.message } };
        const code = error instanceof Error && /^(operator-signal-claim-lost|permission-request-already-answered|operator-signal-already-answered|foreman-action-cancelled)$/.test(error.message)
          ? error.message : "OPERATOR_SIGNAL_UNCOMMITTED";
        return { id, ok: false, result: null, error: { code, message: code === "OPERATOR_SIGNAL_UNCOMMITTED" ? renderPrompt("capability.error-signal", locale) : code } };
      }
      return { id, ok: true, result: op === operatorLoginOperation
        ? { accepted:true, status:"waiting_human" } : { accepted: true, signal_id: id }, error: null };
    },
  }, { responseMode: 0o644, waitOperations:["browser.watch.next","browser.watch.nextNotice",
    // Keep interrupt/stop reachable while a read, plan or watch awaits the host.
    "mcu.watch", "mcu.observe", "mcu.correct", "mcu.execute", "mcu.executeAsync", "mcu.recover", "capability.call"],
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
      vision.close(true);
      await server.stop();
      scriptMailbox ??= openOperatorMailbox(onSignal, machines, tools, skills, afterSignal, locale, available);
      return scriptMailbox.root;
    },
    stop: async () => { active = false; tools?.close(); vision.close(); await scriptMailbox?.stop(); await server.stop(); },
    remove: () => { scriptMailbox?.remove(); tools?.close(); vision.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); },
  };
}
