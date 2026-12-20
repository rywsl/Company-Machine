import { FactoryError } from "./legacy/errors";
import { join } from "node:path";
import type { HarnessSessionRequest } from "./harness";
import { platformContractTarget } from "./platform-contract";

export const externalOperations = new Set(["management.capabilities", "management.help", "a2a.review", "business.run.parameters", "business.run"]);

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

// Accept only the literal helper invocation, never a compound shell command. The live mailbox
// independently enforces the grant, peer identity, latest review, system and parameter contract.
function externalCommand(request: HarnessSessionRequest, input: unknown): boolean {
  if (!request.foremanMailbox || !request.platformContractRoot || !object(input)
    || Object.keys(input).some(key => key !== "command" && key !== "description" && key !== "cwd")
    || input.cwd !== undefined && input.cwd !== (request.containerImage ? "/tmp" : request.cwd)) return false;
  const helper = request.containerImage ? platformContractTarget + "/foreman-mailbox.mjs" : join(request.platformContractRoot, "foreman-mailbox.mjs");
  const command = input.command;
  let op: string, json: string | undefined;
  if (Array.isArray(command) && [3, 4].includes(command.length) && command.every(value => typeof value === "string")
    && (command[0] === "bun" || !request.containerImage && command[0] === process.execPath) && command[1] === helper) {
    [, , op, json] = command;
  } else {
    if (!request.containerImage && process.platform === "win32") return false;
    const line = Array.isArray(command) && command.length === 3 && ["/bin/sh", "/bin/bash"].includes(command[0])
      && ["-c", "-lc"].includes(command[1]) ? command[2] : command;
    if (typeof line !== "string" || /[\r\n\0]/.test(line)) return false;
    const match = /^bun +(\S+) +([a-z0-9.]+)(?: +'([^']*)')?$/.exec(line);
    if (!match || !['"$MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs"', "$MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs",
      ...(request.containerImage ? [helper] : [])].includes(match[1])) return false;
    [, , op, json] = match;
  }
  if (!externalOperations.has(op)) return false;
  let args: unknown;
  try { args = JSON.parse(json ?? "{}"); } catch { return false; }
  if (!object(args)) return false;
  const keys = Object.keys(args);
  if (op === "management.capabilities") return keys.every(key => key === "prefix");
  if (op === "management.help") return keys.length === 1 && typeof args.op === "string" && externalOperations.has(args.op);
  if (op === "a2a.review") return keys.length === 3 && keys.every(key => ["peer", "verdict", "reason"].includes(key));
  return typeof args.systemId === "string" && keys.every(key => key === "systemId" || op === "business.run" && key === "parameters");
}

export function externalForemanPermission(request: HarnessSessionRequest) {
  const seen = new Set<string>();
  return (params: Record<string, unknown> | undefined, sessionId: string) => {
    if (!sessionId || params?.sessionId !== sessionId || !object(params.toolCall) || !Array.isArray(params.options)) return;
    const call = params.toolCall, id = call.toolCallId;
    if (typeof id !== "string" || !id.trim() || id.length > 256 || seen.has(id)) return;
    seen.add(id);
    if (call.kind !== "execute" || !externalCommand(request, call.rawInput)) return;
    const options = params.options.filter(object);
    const once = options.filter(item => item.kind === "allow_once");
    const optionId = once[0]?.optionId;
    if (once.length === 1 && typeof optionId === "string" && optionId.trim() && optionId.length <= 256
      && options.filter(item => item.optionId === optionId).length === 1) return optionId;
  };
}

// Only protocol error codes may cross into the guest. Storage and transport exceptions can contain secrets.
export function a2aMailboxError(cause: unknown): FactoryError {
  const value = cause instanceof FactoryError ? cause.code : cause instanceof Error ? cause.message : undefined;
  const code = value && /^A2A_[A-Z_]{1,60}$/.test(value) ? value : "A2A_REQUEST_FAILED";
  return new FactoryError(code, code);
}
