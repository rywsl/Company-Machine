import { join } from "node:path";
import type { ContainerProvider, Mount } from "../runtime/podman";
import { LocalProvider } from "./legacy/sandbox";
import { operatorMailboxTarget, platformContractTarget } from "./platform-contract";
import { projectSourceRoot } from "./project-source-mounts";
import { materialInputRoot } from "./material-files";
import { operatorScriptInputPath, runOperatorScript } from "./script-operator-container";
import type { OperatorProgram } from "./operator-program";

type InputMount = { source: string; index: number };

/** The Harness has relinquished its process. Reuse the claim, never its model credentials. */
export function runManagedProgram(program: OperatorProgram, signal: AbortSignal, options: {
  container: boolean;
  provider?: () => ContainerProvider;
  mailbox: string;
  contract: string;
  sources?: readonly InputMount[];
  materials?: readonly InputMount[];
  projectId?: string;
  task: unknown;
}) {
  const { container, mailbox, contract, projectId, task } = options;
  const provider = container ? options.provider?.() : new LocalProvider();
  if (!provider || (container && provider.name === "local")) throw new Error("operator-script-runtime-unavailable");
  const mounts: Mount[] = container ? [
    { source: join(mailbox, "requests"), target: operatorMailboxTarget + "/requests", readonly: false },
    { source: join(mailbox, "responses"), target: operatorMailboxTarget + "/responses", readonly: true },
    { source: contract, target: platformContractTarget, readonly: true },
  ] : [];
  if (container) {
    for (const { source, index } of options.sources ?? []) mounts.push({ source, target: projectSourceRoot + "/" + index, readonly: true });
    for (const { source, index } of options.materials ?? []) mounts.push({ source, target: materialInputRoot + "/" + index, readonly: true });
  }
  return program.run((bundle, payload, current) => runOperatorScript(provider, bundle, { ...payload, task }, {
    MAO_OPERATOR_MODE: "script",
    MAO_OPERATOR_SCRIPT_INPUT: operatorScriptInputPath,
    MAO_BUSINESS_SYSTEM_ID: String(payload.businessSystemId),
    MAO_OPERATOR_MAILBOX: container ? operatorMailboxTarget : mailbox,
    MAO_PLATFORM_CONTRACT_ROOT: container ? platformContractTarget : contract,
    ...(projectId ? { MAO_PROJECT_ID: projectId } : {}),
  }, mounts, current), signal);
}
