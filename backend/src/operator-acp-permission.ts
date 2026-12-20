import type { HarnessEvent, HarnessSessionRequest } from "./harness";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { materialOutputRoot } from "./material-files";
import { machineWorkspaceTarget } from "./machine-development-types";
import { platformContractTarget } from "./platform-contract";
import { projectSourceRoot } from "./project-source-mounts";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Native tools can request a single read of the contract, or an edit inside the assigned development directory. */
function localFile(root: string | undefined, path: string) {
  if (!root || !isAbsolute(root) || !isAbsolute(path) || path !== resolve(path) || /[\0-\x1f]/.test(path)) return false;
  try {
    const directory = realpathSync(root);
    const delta = relative(directory, path);
    if (!delta || delta === ".." || delta.startsWith(".." + sep) || isAbsolute(delta) || delta.includes(":")) return false;
    const existing = lstatSync(path, { throwIfNoEntry: false }) ? path : dirname(path);
    return realpathSync(existing) === existing;
  } catch { return false; }
}

function toolScope(request: HarnessSessionRequest, call: Record<string, unknown>) {
  const native = !request.containerImage;
  if (!native && !/^[^\s@]+@sha256:[a-f0-9]{64}$/i.test(request.containerImage ?? "")) return;
  const input = record(call.rawInput);
  if (!input) return;
  if (call.kind === "execute") {
    const command = input.command;
    if (typeof command !== "string" && !(Array.isArray(command) && command.every(v => typeof v === "string"))) return;
    if (!command.length || input.runAs || input.sandbox_permissions || input.elevated) return;
    if (!native && request.operatorHarnessAccess === "full_container") return "covered";
    if (native) {
      if (!request.operatorMailbox || !request.platformContractRoot || Object.keys(input).length !== 1
        || !Array.isArray(command) || ![3, 4].includes(command.length) || !["bun", process.execPath].includes(command[0])
        || command[1] !== join(request.platformContractRoot, "machine.mjs") || !/^[a-z][a-zA-Z0-9.]+$/.test(command[2])) return;
      if (command.length === 4) {
        try { if (!record(JSON.parse(command[3]))) return; } catch { return; }
      }
      // The fixed client routes only through this task's mailbox, which checks grants and ownership.
      return "covered";
    }
    if (Object.keys(input).length === 1 && request.operatorMailbox && request.platformContractRoot
      && Array.isArray(command) && command[0] === "bun" && command[1] === platformContractTarget + "/machine.mjs") {
      if (command.length === 3 && ["machine.list", "operator.task.get", "tool.list", "browser.session.list", "a2a.list"].includes(command[2])) return "covered";
      if (command.length === 4 && ["a2a.list", "a2a.send", "a2a.get", "a2a.review"].includes(command[2])) {
        try { if (record(JSON.parse(command[3]))) return "covered"; } catch { return; }
      }
    }
    return;
  }
  if (call.kind !== "edit" && call.kind !== "read") return;
  const keys = Object.keys(input);
  const paths = keys.filter(key => ["path", "file_path", "filePath"].includes(key));
  if (paths.length !== 1 || keys.some(key => ![paths[0], "offset", "limit", "old_string", "new_string", "content", "replace_all"].includes(key))) return;
  const path = input[paths[0]!];
  if (typeof path !== "string") return;
  if (call.locations !== undefined && (!Array.isArray(call.locations) || call.locations.some(location => record(location)?.path !== path))) return;
  if (native) {
    if (localFile(request.machineWorkspace, path) || call.kind === "read" && localFile(request.platformContractRoot, path)) return "covered";
    return;
  }
  if (!path.startsWith("/") || /[\\\u0000-\u001f]/.test(path)
    || path.slice(1).split("/").some(segment => !segment || segment === "." || segment === "..")) return;
  const within = (dir: string) => path.startsWith(dir + "/");
  if (request.projectSources?.some(({ index }) => within(projectSourceRoot + "/" + index))) {
    return call.kind === "edit" && !request.operatorSandboxGrant?.sourceWrite ? "sourceWrite" : "covered";
  }
  if (request.platformContractRoot && call.kind === "read" && within(platformContractTarget)
    || request.machineWorkspace && within(machineWorkspaceTarget)
    || request.operatorWritableWorkspace && request.materialFiles && within(materialOutputRoot)
    || within("/workspace") && !request.operatorSandboxMounts?.some(mount => within(mount.target))) return "covered";
}

/** Native prompts cannot widen the permissions of this attempt or grant a persistent choice. */
export function operatorAcpPermission(request: HarnessSessionRequest) {
  const seen = new Set<string>();
  return async (params: Record<string, unknown> | undefined, sessionId: string) => {
    const call = record(params?.toolCall);
    const id = call?.toolCallId;
    const choices = Array.isArray(params?.options) ? params.options.map(record) : [];
    function once(kind: string) {
      const matches = choices.filter(choice => choice?.kind === kind);
      const optionId = matches[0]?.optionId;
      if (matches.length === 1 && typeof optionId === "string" && optionId.trim() && optionId.length <= 256
        && choices.filter(choice => choice?.optionId === optionId).length === 1) return optionId;
    }
    const deny = (reason: string, event?: HarnessEvent, cancel = false) => ({
      optionId: cancel ? undefined : once("reject_once"),
      event: event ?? { type: "session.failed" as const, sessionId, text: reason,
        metadata: { terminal: true, officialFailure: true, reason } },
    });
    if (!sessionId || params?.sessionId !== sessionId || !call || typeof id !== "string" || !id.trim() || id.length > 256
      || !await request.operatorPermissionActive?.()) {
      return deny("operator-permission-expired: reopen the current claimed session", undefined, true);
    }
    if (seen.has(id)) return deny("operator-permission-repeated: check the original tool receipt before retrying");
    seen.add(id);
    const scope = toolScope(request, call);
    const allow = once("allow_once");
    if (scope === "covered" && allow) return { optionId: allow, event: undefined };
    if (scope === "sourceWrite") {
      return deny("sourceWrite", { type: "operator.signal", sessionId, metadata: {
        kind: "permission_request", severity: "blocking", requires_action: true, required_resource: "source-write",
        summary: "Operator needs write access to the mounted project source.",
        requested_action: "Review sourceWrite. After approval check the unexecuted edit before continuing.",
        permission_request: { sourceWrite: true },
      } });
    }
    return deny(scope === "covered" ? "operator-permission-once-required: offer an allow_once option"
      : "operator-permission-unverified: use the authorized Operator mailbox or request a specific sandbox capability");
  };
}
