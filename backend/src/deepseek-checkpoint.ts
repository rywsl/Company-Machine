import { createHash } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { runCommand } from "../runtime/podman";
import { randomUuid } from "./legacy/foundation";

export interface DeepSeekOperatorCheckpoint {
  root: string;
  unitRunId: string;
  claimId: string;
  binding: string[];
  required: boolean;
  engineId?: string;
  bindEngine(engineId: string): Promise<void>;
  verifyClaim(): Promise<void>;
  handoff?: {
    prepare(root: string, argv: string[], env: Record<string, string>, engineId: string, binding: string[]): Promise<void>;
    recordContainer(containerId: string): Promise<void>;
  };
}

export const deepSeekContainerHome = "/tmp/.dsh";
const claimLabel = "mao.operator.claim";
const claimIdPattern = /^[a-f0-9-]{36}$/i;
const machineIdPattern = /^[a-f0-9]{32}$/i;

function scopeDigest(...scope: string[]): string {
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function checkpointHostIdentity(): string {
  // A local engine can safely reopen its own sessions after a host reboot.
  try {
    const machineId = readFileSync("/etc/machine-id", "utf8").trim().toLowerCase();
    if (machineIdPattern.test(machineId) && !/^0+$/.test(machineId)) return `machine:${machineId}`;
  } catch { /* Minimal Linux appliances can have no machine-id. */ }

  const { homedir, uid } = userInfo();
  const path = join(homedir, ".mao-deepseek-engine-host-id");
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    const generated = randomUuid().replaceAll("-", "");
    const prepared = `${path}.${generated}`;
    writeFileSync(prepared, generated, { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
    try { linkSync(prepared, path); }
    catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; }
    finally { unlinkSync(prepared); }
  }
  const status = lstatSync(path);
  const localId = status.isFile() && status.uid === uid && (status.mode & 0o077) === 0 ? readFileSync(path, "utf8") : "";
  if (!machineIdPattern.test(localId)) throw new Error("operator-session-engine-identity-unavailable");
  return `local:${localId}`;
}

export async function identifyDeepSeekCheckpointEngine(engine: string[], kind: "podman" | "kiri", env?: Record<string, string>): Promise<string> {
  let host: string;
  let socket = "";
  try {
    host = checkpointHostIdentity();
    if (kind === "kiri") {
      const endpoint = engine.at(-1) ?? "";
      if (!endpoint.startsWith("unix:///")) throw new Error("Kiri socket required");
      socket = realpathSync(endpoint.slice("unix://".length));
    }
  } catch { throw new Error("operator-session-engine-identity-unavailable"); }
  const field = kind === "kiri" ? "{{.ID}}" : "{{.Store.GraphRoot}}";
  const result = await runCommand([...engine, "info", "--format", field], { timeoutMs: 15_000, env, inheritEnv: false });
  const identity = new TextDecoder().decode(result.stdout).trim();
  if (result.exitCode !== 0 || !identity || identity.includes("\n") || identity === "<no value>") {
    throw new Error("operator-session-engine-identity-unavailable");
  }
  return scopeDigest(host, kind, socket, identity);
}

function checkpointDirectory(scope: Pick<DeepSeekOperatorCheckpoint, "unitRunId" | "binding">, root: string) {
  const unit = scopeDigest(root, scope.unitRunId);
  const privateRoot = join(root, "deepseek-operator-sessions");
  const directory = join(privateRoot, scopeDigest(unit, ...scope.binding));
  return { unit, privateRoot, directory, source: join(directory, "sessions") };
}

export function existingDeepSeekHandoffSource(root: string, unitRunId: string, binding: string[], claimId: string): string {
  const localScope = { unitRunId, binding: [...binding, claimId] };
  const { source } = checkpointDirectory(localScope, realpathSync(resolve(root)));
  if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || realpathSync(source) !== source) {
    throw new Error("operator-session-storage-unavailable");
  }
  return source;
}

export function requireDeepSeekCheckpointFiles(scope: DeepSeekOperatorCheckpoint): void {
  let root: string;
  try { root = realpathSync(resolve(scope.root)); }
  catch { throw new Error("operator-session-storage-unavailable"); }
  const { source } = checkpointDirectory(scope, root);
  if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || realpathSync(source) !== source) {
    throw new Error("operator-session-storage-unavailable");
  }
}

export function openDeepSeekOperatorCheckpoint(scope: DeepSeekOperatorCheckpoint) {
  const root = resolve(scope.root);
  if (/[,\u0000-\u001f\u007f]/.test(root) || !claimIdPattern.test(scope.claimId)) {
    throw new Error("operator-session-storage-invalid");
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const canonicalRoot = realpathSync(root);
  if (/[,\u0000-\u001f\u007f]/.test(canonicalRoot)) throw new Error("operator-session-storage-invalid");
  const localScope = scope.handoff ? { ...scope, binding: [...scope.binding, scope.claimId] } : scope;
  const { unit, privateRoot, directory, source } = checkpointDirectory(localScope, canonicalRoot);
  const name = "mao-deepseek-operator-" + unit.slice(0, 32);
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
      { timeoutMs: 15_000, env, inheritEnv: false });
    if (result.exitCode !== 0) return;
    const [id, claimId] = new TextDecoder().decode(result.stdout).trim().split(/\s+/);
    if (/^[a-f0-9]{64}$/i.test(id) && claimIdPattern.test(claimId)) return { id, claimId };
  }

  return {
    source,
    name,
    label: claimLabel + "=" + scope.claimId,
    async recordContainer(engine: string[], env: Record<string, string>): Promise<void> {
      if (!scope.handoff) return;
      for (let attempt = 0; attempt < 30; attempt++) {
        await scope.verifyClaim();
        const container = await inspect(engine, env);
        if (container?.claimId === scope.claimId) {
          await scope.handoff.recordContainer(container.id);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("operator-session-handoff-container-unavailable");
    },
    async beforeLaunch(engine: string[], env?: Record<string, string>): Promise<void> {
      await scope.verifyClaim();
      if (!scope.required) return;
      const previous = await inspect(engine, env);
      // A successor can only use a different claim. Verify ownership after
      // inspect before removing the observed container by immutable ID.
      await scope.verifyClaim();
      if (previous && previous.claimId !== scope.claimId) {
        const result = await runCommand([...engine, "rm", "-f", previous.id], { timeoutMs: 15_000, env, inheritEnv: false });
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
        await runCommand([...engine, "rm", "-f", owned.id], { timeoutMs: 15_000, env, inheritEnv: false });
      }
    },
  };
}
