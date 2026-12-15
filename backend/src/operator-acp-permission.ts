import type { HarnessEvent, HarnessSessionRequest } from "./harness";
import { materialOutputRoot } from "./material-files";
import { machineWorkspaceTarget } from "./machine-development-types";
import { platformContractTarget } from "./platform-contract";
import { projectSourceRoot } from "./project-source-mounts";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function toolScope(request: HarnessSessionRequest, call: Record<string, unknown>) {
  if (!/^[^\s@]+@sha256:[a-f0-9]{64}$/i.test(request.containerImage ?? "")) return;
  const input = record(call.rawInput);
  if (!input) return;
  if (call.kind === "execute") {
    const command = input.command;
    if (typeof command !== "string" && !(Array.isArray(command) && command.every(v => typeof v === "string"))) return;
    if (!command.length || input.runAs || input.sandbox_permissions || input.elevated) return;
    if (request.operatorHarnessAccess === "full_container") return "covered";
    if (Object.keys(input).length === 1 && request.operatorMailbox && request.platformContractRoot
      && Array.isArray(command) && command.length === 3 && command[0] === "bun"
      && command[1] === platformContractTarget + "/machine.mjs"
      && ["machine.list", "operator.task.get", "tool.list", "browser.session.list"].includes(command[2])) return "covered";
    return;
  }
  if (call.kind !== "edit" && call.kind !== "read") return;
  const keys = Object.keys(input);
  const paths = keys.filter(key => ["path", "file_path", "filePath"].includes(key));
  if (paths.length !== 1 || keys.some(key => ![paths[0], "offset", "limit", "old_string", "new_string", "content", "replace_all"].includes(key))) return;
  const path = input[paths[0]!];
  if (typeof path !== "string" || !path.startsWith("/") || /[\\\u0000-\u001f]/.test(path)
    || path.slice(1).split("/").some(segment => !segment || segment === "." || segment === "..")) return;
  if (call.locations !== undefined && (!Array.isArray(call.locations) || call.locations.some(location => record(location)?.path !== path))) return;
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
