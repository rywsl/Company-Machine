import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { runCommand } from "../runtime/podman";
import { existingDeepSeekHandoffSource, identifyDeepSeekCheckpointEngine } from "./deepseek-checkpoint";
import { decryptDeepSeekCheckpoint, encryptDeepSeekCheckpoint, type DeepSeekCheckpointScope } from "./deepseek-checkpoint-transfer";
import { randomUuid } from "./legacy/foundation";
import type { KmsProvider } from "./providers";
import type { AsyncBusinessStore } from "./async-db";
import type { AsyncStorageProviders } from "./storage-factory";

interface LocalPodman {
  kind: "podman";
  argv: string[];
  env: Record<string, string>;
}

export interface DeepSeekCheckpointSource {
  scope: DeepSeekCheckpointScope;
  engineId: string;
  containerId: string;
  claimId: string;
  image: string;
}

export interface SealedDeepSeekCheckpoint {
  source: DeepSeekCheckpointSource;
  envelopeDigest: string;
  envelope: Uint8Array;
}

export interface DeepSeekCheckpointWriter {
  kind: "source";
  generation: number;
  claimId: string;
  engineId: string;
  bindingDigest: string;
  image: string;
  containerId?: string;
  drainedSessionId?: string;
}

export interface DeepSeekCheckpointReceipt {
  kind: "published";
  source: DeepSeekCheckpointSource;
  blobDigest: string;
  envelopeDigest: string;
  keyId: string;
}

export type DeepSeekHandoffStorage = Pick<AsyncStorageProviders, "kms" | "blob"> & { keyId: string };

export interface DeepSeekCheckpointAdoption {
  targetEngineId: string;
  targetClaimId: string;
}

export interface DeepSeekCheckpointHandoffAuthority {
  /** Verify an export reservation under the live source claim. The reservation bars a new writer from launching. */
  verifyExport(source: DeepSeekCheckpointSource): Promise<void>;
  /** Verify the target owns adoption of the committed digest and the exact closed source generation. */
  verifyAdoption(source: DeepSeekCheckpointSource, adoption: DeepSeekCheckpointAdoption, envelopeDigest: string): Promise<void>;
}

const maxBytes = 4 * 1024 * 1024;
const maxEnvelopeBytes = 6 * 1024 * 1024;
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const mount = "/checkpoint";
const containerUid = "10001";
const script = String.raw`
const fs = require("node:fs");
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const [operation, id, mount, limit, uid] = process.argv.slice(1);
const directory = (path) => {
  const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  if (!fs.fstatSync(fd).isDirectory()) throw Error();
  return "/proc/self/fd/" + fd;
};
const within = (parent, name) => parent + "/" + name;
const create = (path) => {
  try { fs.mkdirSync(path, { mode: 0o700 }); } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
};
async function transfer() {
  if (String(process.getuid()) !== uid || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw Error();
  const writing = operation === "import";
  if (!writing && operation !== "export") throw Error();
  const workspace = within(directory(mount), "--tmp--");
  if (writing) create(workspace);
  const session = within(directory(workspace), id);
  if (writing) fs.mkdirSync(session, { mode: 0o700 });
  const path = within(directory(session), "session.v4.jsonl.zstd");
  if (writing) {
    let length = 0;
    const chunks = [];
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > Number(limit)) throw Error();
      chunks.push(chunk);
    }
    if (!length) throw Error();
    const prepared = within(directory(session), ".restore");
    fs.writeFileSync(prepared, Buffer.concat(chunks), { mode: 0o600, flag: "wx", flush: true });
    fs.linkSync(prepared, path);
    fs.unlinkSync(prepared);
    return;
  }
  const file = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  const before = fs.fstatSync(file, { bigint: true });
  if (!before.isFile() || before.uid !== BigInt(uid) || before.nlink !== 1n || before.size < 1n || before.size > BigInt(limit)) throw Error();
  const bytes = Buffer.alloc(Number(before.size));
  let offset = 0;
  while (offset < bytes.length) {
    const count = fs.readSync(file, bytes, offset, bytes.length - offset, offset);
    if (!count) throw Error();
    offset += count;
  }
  const after = fs.fstatSync(file, { bigint: true });
  if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || after.nlink !== 1n) throw Error();
  process.stdout.write(bytes);
}
transfer().catch(() => { process.exitCode = 1; });
`;

export function checkpointTransferCommand(image: string, operation: "export" | "import", sessionId: string) {
  return ["--entrypoint", "bun", image, "--no-install", "--no-env-file", "-e", script,
    operation, sessionId, mount, String(maxBytes), containerUid];
}

interface TransferProcess {
  exited: Promise<number>;
  stdout: ReadableStream<Uint8Array>;
  kill(signal?: string): void;
}

const launcher = Bun as typeof Bun & {
  spawn(argv: string[], options: {
    stdin: Uint8Array | "ignore";
    stdout: "pipe";
    stderr: "ignore";
    env: Record<string, string>;
  }): TransferProcess;
};

function confirmSource(source: DeepSeekCheckpointSource): void {
  if (!hex.test(source.containerId) || !hex.test(source.engineId) || !uuid.test(source.claimId) || !uuid.test(source.scope.sessionId)
    || !/^[^\s@]+@sha256:[0-9a-f]{64}$/.test(source.image)) {
    throw new Error("operator-session-handoff-invalid-source");
  }
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verifyLocal(engine: LocalPodman, expected: string): Promise<void> {
  if (process.platform !== "linux" || engine.kind !== "podman" || engine.argv.length !== 1
    || engine.env.CONTAINER_HOST || engine.env.CONTAINER_CONNECTION) throw new Error("operator-session-handoff-local-podman-required");
  if (await identifyDeepSeekCheckpointEngine([...engine.argv, "--remote=false"], "podman", engine.env) !== expected) {
    throw new Error("operator-session-handoff-engine-mismatch");
  }
}

async function requireRemoved(engine: LocalPodman, containerId: string): Promise<void> {
  const result = await runCommand([...engine.argv, "--remote=false", "container", "exists", containerId],
    { env: engine.env, inheritEnv: false, timeoutMs: 10_000 });
  if (result.exitCode === 0) throw new Error("operator-session-handoff-source-present");
  if (result.exitCode !== 1) throw new Error("operator-session-handoff-source-state-unavailable");
}

async function transfer(engine: LocalPodman, image: string, root: string, sessionId: string, operation: "export" | "import", input?: Uint8Array): Promise<Uint8Array> {
  if (!isAbsolute(root) || /[,\u0000-\u001f\u007f]/.test(root)
    || realpathSync(root) !== root || !lstatSync(root).isDirectory()) throw new Error("operator-session-handoff-invalid-mount");
  const name = "mao-checkpoint-transfer-" + randomUuid();
  const mountOptions = "type=bind,source=" + root + ",target=" + mount + (operation === "export" ? ",readonly" : "");
  const child = launcher.spawn([
    ...engine.argv, "--remote=false", "run", "--rm", "--name", name, "--pull=never",
    "--log-driver=none", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--user", containerUid + ":" + containerUid, "--mount", mountOptions,
    ...(operation === "import" ? ["-i"] : []), ...checkpointTransferCommand(image, operation, sessionId),
  ], { stdin: input ?? "ignore", stdout: "pipe", stderr: "ignore", env: engine.env });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reader = child.stdout.getReader();
  try {
    const read = async () => {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > maxBytes || operation === "import") throw new Error("operator-session-handoff-invalid-output");
        chunks.push(value);
      }
      return Buffer.concat(chunks) as Uint8Array;
    };
    const done = Promise.all([child.exited, read()]);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("operator-session-handoff-transfer-timeout")), 25_000);
    });
    const [exitCode, output] = await Promise.race([done, timeout]);
    if (exitCode !== 0) throw new Error("operator-session-handoff-transfer-failed");
    return output;
  } catch (error) {
    child.kill("SIGKILL");
    await runCommand([...engine.argv, "--remote=false", "rm", "-f", name],
      { env: engine.env, inheritEnv: false, timeoutMs: 10_000 }).catch(() => {});
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    await reader.cancel().catch(() => {});
  }
}

export async function sealClosedDeepSeekHandoff(
  engine: LocalPodman, root: string, source: DeepSeekCheckpointSource,
  authority: DeepSeekCheckpointHandoffAuthority, kms: KmsProvider, keyId: string,
): Promise<SealedDeepSeekCheckpoint> {
  confirmSource(source);
  await authority.verifyExport(source);
  await verifyLocal(engine, source.engineId);
  await requireRemoved(engine, source.containerId);
  const bytes = await transfer(engine, source.image, root, source.scope.sessionId, "export");
  const envelope = await encryptDeepSeekCheckpoint(bytes, source.scope, kms, keyId);
  await requireRemoved(engine, source.containerId);
  await authority.verifyExport(source);
  return { source, envelopeDigest: digest(envelope), envelope };
}

export async function adoptClosedDeepSeekHandoff(
  engine: LocalPodman, root: string, sealed: SealedDeepSeekCheckpoint, adoption: DeepSeekCheckpointAdoption,
  authority: DeepSeekCheckpointHandoffAuthority, kms: KmsProvider, keyId: string,
): Promise<void> {
  confirmSource(sealed.source);
  if (!uuid.test(adoption.targetClaimId) || !hex.test(adoption.targetEngineId)
    || sealed.envelope.byteLength > maxEnvelopeBytes || digest(sealed.envelope) !== sealed.envelopeDigest) {
    throw new Error("operator-session-handoff-invalid-adoption");
  }
  await authority.verifyAdoption(sealed.source, adoption, sealed.envelopeDigest);
  await verifyLocal(engine, adoption.targetEngineId);
  const bytes = await decryptDeepSeekCheckpoint(sealed.envelope, sealed.source.scope, kms, keyId);
  await authority.verifyAdoption(sealed.source, adoption, sealed.envelopeDigest);
  await transfer(engine, sealed.source.image, root, sealed.source.scope.sessionId, "import", bytes);
  await authority.verifyAdoption(sealed.source, adoption, sealed.envelopeDigest);
}

/** One worker owns this driver from launch reservation through a drained resource wait. */
export class DeepSeekCheckpointHandoffRun {
  private local?: {
    root: string;
    engine: LocalPodman;
    engineId: string;
    generation: number;
    bindingDigest: string;
    containerId?: string;
  };

  constructor(
    private readonly store: AsyncBusinessStore,
    private readonly storage: DeepSeekHandoffStorage,
    private readonly unitRunId: string,
    private readonly claimId: string,
    private readonly image: string,
    private receipt?: DeepSeekCheckpointReceipt,
    private readonly drained?: { root: string; source: DeepSeekCheckpointSource },
  ) {}

  private authority(): DeepSeekCheckpointHandoffAuthority {
    return {
      verifyExport: (source) => this.store.verifyUnitCheckpointExport(source),
      verifyAdoption: async (source, adoption, envelopeDigest) => {
        const pinned = this.receipt;
        if (!pinned || pinned.source !== source || adoption.targetClaimId !== this.claimId || pinned.envelopeDigest !== envelopeDigest) {
          throw new Error("operator-session-handoff-adoption-lost");
        }
        await this.store.verifyUnitCheckpointAdoption(this.unitRunId, this.claimId, pinned);
      },
    };
  }

  async prepare(root: string, argv: string[], env: Record<string, string>, engineId: string, binding: string[]): Promise<void> {
    const permitted = ["PATH", "HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "USER", "LOGNAME"];
    const engine: LocalPodman = { kind: "podman", argv, env: Object.fromEntries(Object.entries(env).filter(([name]) => permitted.includes(name))) };
    const bindingDigest = digest(new TextEncoder().encode(JSON.stringify(binding)));
    if (this.drained && !this.receipt) {
      const { root: previousRoot, source } = this.drained;
      if (source.engineId !== engineId || source.scope.bindingDigest !== bindingDigest || source.image !== this.image) {
        throw new Error("operator-session-handoff-checkpoint-unavailable");
      }
      confirmSource(source);
      await this.store.verifyUnitCheckpointExport(source, undefined, this.claimId);
      await verifyLocal(engine, source.engineId);
      const oldRoot = existingDeepSeekHandoffSource(previousRoot, this.unitRunId, binding, source.claimId);
      // The previous container ID is pinned under the old claim before ACP starts.
      await runCommand([...engine.argv, "--remote=false", "rm", "-f", source.containerId],
        { env: engine.env, inheritEnv: false, timeoutMs: 15_000 });
      this.receipt = await this.publishSource(engine, oldRoot, source, this.claimId);
    }
    if (this.receipt) {
      const { blobDigest, envelopeDigest, source, keyId } = this.receipt;
      if (keyId !== this.storage.keyId || source.scope.bindingDigest !== bindingDigest || source.image !== this.image) {
        throw new Error("operator-session-handoff-binding-mismatch");
      }
      const head = await this.storage.blob.head(blobDigest);
      if (!head || head.size < 1 || head.size > maxEnvelopeBytes) throw new Error("operator-session-handoff-artifact-unavailable");
      const envelope = await this.storage.blob.get(blobDigest);
      await adoptClosedDeepSeekHandoff(engine, root, { source, envelope, envelopeDigest }, { targetEngineId: engineId, targetClaimId: this.claimId },
        this.authority(), this.storage.kms, this.storage.keyId);
    }
    const generation = await this.store.reserveUnitCheckpointWriter(this.unitRunId,
      { image: this.image, engineId, bindingDigest, claimId: this.claimId }, this.receipt);
    this.local = { root, engine, engineId, bindingDigest, generation };
  }

  async recordContainer(containerId: string): Promise<void> {
    const local = this.local;
    if (!local || !hex.test(containerId)) throw new Error("operator-session-handoff-container-unavailable");
    await this.store.recordUnitCheckpointContainer(this.unitRunId, this.claimId, local.generation, containerId);
    local.containerId = containerId;
  }

  async markDrained(sessionId: string): Promise<void> {
    const local = this.local;
    if (!local?.containerId) throw new Error("operator-session-handoff-container-unavailable");
    await this.store.markUnitCheckpointDrained(this.unitRunId, this.claimId, local.generation, sessionId);
  }

  async publish(sessionId: string): Promise<void> {
    const local = this.local;
    if (!local?.containerId) throw new Error("operator-session-handoff-container-unavailable");
    const source: DeepSeekCheckpointSource = {
      image: this.image, engineId: local.engineId, claimId: this.claimId, containerId: local.containerId,
      scope: { unitRunId: this.unitRunId, sessionId, generation: local.generation, bindingDigest: local.bindingDigest },
    };
    await this.publishSource(local.engine, local.root, source);
  }

  private async publishSource(engine: LocalPodman, root: string, source: DeepSeekCheckpointSource, recoveryClaimId?: string): Promise<DeepSeekCheckpointReceipt> {
    const authority = {
      ...this.authority(),
      verifyExport: (pinned: DeepSeekCheckpointSource) => this.store.verifyUnitCheckpointExport(pinned, undefined, recoveryClaimId),
    };
    const { envelopeDigest, envelope } = await sealClosedDeepSeekHandoff(engine, root, source, authority, this.storage.kms, this.storage.keyId);
    const blobDigest = await this.storage.blob.put(envelope, "sha256:" + envelopeDigest);
    const receipt = { kind: "published" as const, source, blobDigest, envelopeDigest, keyId: this.storage.keyId };
    await this.store.verifyUnitCheckpointExport(source, receipt, recoveryClaimId);
    return receipt;
  }
}
