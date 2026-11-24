import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCommand } from "../runtime/podman";

export interface DeepSeekOperatorCheckpoint {
  root: string;
  unitRunId: string;
  claimId: string;
  binding: string[];
  required: boolean;
  verifyClaim(): Promise<void>;
}

export const deepSeekContainerHome = "/tmp/.dsh";
const claimLabel = "mao.operator.claim";
const claimIdPattern = /^[a-f0-9-]{36}$/i;

function scopeDigest(...scope: string[]): string {
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

export function openDeepSeekOperatorCheckpoint(scope: DeepSeekOperatorCheckpoint) {
  const root = resolve(scope.root);
  if (/[,\u0000-\u001f\u007f]/.test(root) || !claimIdPattern.test(scope.claimId)) {
    throw new Error("operator-session-storage-invalid");
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const canonicalRoot = realpathSync(root);
  if (/[,\u0000-\u001f\u007f]/.test(canonicalRoot)) throw new Error("operator-session-storage-invalid");
  const unit = scopeDigest(canonicalRoot, scope.unitRunId);
  const name = "mao-deepseek-operator-" + unit.slice(0, 32);
  const privateRoot = join(canonicalRoot, "deepseek-operator-sessions");
  const directory = join(privateRoot, scopeDigest(unit, ...scope.binding));
  const source = join(directory, "sessions");
  if (scope.required && !lstatSync(source, { throwIfNoEntry: false })) {
    throw new Error("operator-session-storage-unavailable");
  }
  for (const parent of [privateRoot, directory]) {
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const status = lstatSync(parent);
    if (!status.isDirectory() || realpathSync(parent) !== parent || (status.mode & 0o077) !== 0) {
      throw new Error("operator-session-storage-invalid");
    }
  }
  // The engine maps the Operator's non-root UID into a different host UID. Its
  // writable mount sits below two host-only directories and exposes only sessions.
  mkdirSync(source, { recursive: true, mode: 0o777 });
  if (!lstatSync(source).isDirectory() || realpathSync(source) !== source) {
    throw new Error("operator-session-storage-invalid");
  }
  chmodSync(source, 0o1777);

  async function inspect(engine: string[], env?: Record<string, string>) {
    const result = await runCommand([...engine, "inspect", "--format", '{{.Id}} {{index .Config.Labels "' + claimLabel + '"}}', name],
      { timeoutMs: 15_000, env });
    if (result.exitCode !== 0) return;
    const [id, claimId] = new TextDecoder().decode(result.stdout).trim().split(/\s+/);
    if (/^[a-f0-9]{64}$/i.test(id) && claimIdPattern.test(claimId)) return { id, claimId };
  }

  return {
    source,
    name,
    label: claimLabel + "=" + scope.claimId,
    async beforeLaunch(engine: string[], env?: Record<string, string>): Promise<void> {
      await scope.verifyClaim();
      if (!scope.required) return;
      const previous = await inspect(engine, env);
      // A successor can only use a different claim. Verify ownership after
      // inspect before removing the observed container by immutable ID.
      await scope.verifyClaim();
      if (previous && previous.claimId !== scope.claimId) {
        const result = await runCommand([...engine, "rm", "-f", previous.id], { timeoutMs: 15_000, env });
        if (result.exitCode !== 0 && (await inspect(engine, env))?.id === previous.id) {
          throw new Error("operator-session-container-still-running");
        }
        await scope.verifyClaim();
      }
    },
    async close(engine: string[], env?: Record<string, string>): Promise<void> {
      const owned = await inspect(engine, env);
      if (owned?.claimId === scope.claimId) {
        // Remove by immutable ID so delayed cleanup cannot remove a replacement
        // that was started under the same engine name after inspect.
        await runCommand([...engine, "rm", "-f", owned.id], { timeoutMs: 15_000, env });
      }
    },
  };
}
