/**
 * Engine-neutral sandbox contracts and a Podman CLI implementation.
 *
 * The control plane supplies an argv array and receives structured results.
 * This module never invokes a shell and never talks to a model provider.
 */

import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { EgressPlan } from "../src/legacy/egress";
import { SystemClock, type Clock } from "../src/legacy/foundation";
import type { startEgressForwarder } from "../src/legacy/egress-forwarder";
import { egressRelayName, launchEgressRelay, type ContainerEgress } from "./egress-relay";
import { spawnLoggedProcess, type LogPaths } from "./process-logs";
import { resolveDockerHubImage } from "./dockerhub-mirror";
import { machineBaseImage, openMachineServicePorts, removeMachineServicePorts, type MachineDatabasePort, type MachineServicePorts } from "./machine-service-ports";

export type NetworkMode = "none" | "egress";

export type Mount = {
  source: string;
  target: string;
  readonly: boolean;
};

export type SandboxSpec = {
  name: string;
  image: string;
  mounts: Mount[];
  workdir?: string;
  env?: Record<string, string>;
  network?: NetworkMode;
  egressPlan?: EgressPlan;
  cpus?: number;
  memoryMb?: number;
  workspaceVolume?: string;
  shmMb?: number;
  tmpMb?: number;
  pids?: number;
  writable?: string[];
  command?: string[];
  servicePort?: number;
  tcpForward?: MachineDatabasePort;
  useImageCommand?: boolean;
  localLaunch?: import("./local-supervision").LocalLaunch;
};

export type ExecResult = {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
};

export type CommandResult = {
  exitCode: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  logsWritten?: true;
};

export type CommandOptions = {
  timeoutMs?: number;
  env?: Record<string, string>;
  inheritEnv?: boolean;
  logs?: LogPaths;
  stdin?: Uint8Array;
};

export type CommandRunner = (
  argv: string[],
  options?: CommandOptions,
) => Promise<CommandResult>;

export type Sandbox = {
  readonly name: string;
  readonly upstreamPort?: number;
  alive?(): Promise<boolean> | boolean;
  stopReceipt?(): Record<string, unknown> | undefined;
  exec(
    argv: string[],
    options: {
      timeoutMs: number;
      stdout: string;
      stderr: string;
      env?: Record<string, string>;
      workdir?: string;
      stdin?: Uint8Array;
    },
  ): Promise<ExecResult>;
  close(): Promise<void>;
};

export type RuntimeHealth = {
  available: boolean;
  platform: string;
  executable: string;
  machine: string | null;
  rootless: boolean | null;
  reason?: string;
};

export type ContainerProvider = {
  readonly name: string;
  supportsTcpForward?(): boolean;
  removeWebInstance?(name: string): Promise<void>;
  buildRunArgv(spec: SandboxSpec): string[];
  health(): Promise<RuntimeHealth>;
  ensureReady(): Promise<RuntimeHealth>;
  resolveImage(image: string): Promise<string>;
  ensureImage?(image: string): Promise<string>;
  findLocalImageWithExecutable?(reference: string, executable: string, options?: { managedBun: boolean }): Promise<string | undefined>;
  buildImage?(context: string, tag: string, args?: Record<string, string>, containerfile?: string): Promise<string>;
  prepareInjectVolume(image: string, volume: string): Promise<void>;
  open(spec: SandboxSpec): Promise<Sandbox>;
  attach?(spec: SandboxSpec): Promise<Sandbox>;
  removeVolume(name: string): Promise<boolean>;
  reap(jobId: string, attempt: number): Promise<number>;
};

const IMAGE_REF = /^(?:[A-Za-z0-9][A-Za-z0-9._:/-]*@)?sha256:[0-9a-f]{64}$/;
const MANAGED_IMAGE = /^localhost\/mao-managed\/(?:foreman|web)-[a-z0-9][a-z0-9-]{0,63}(?=[:@]|$)/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const VOLUME = /^[A-Za-z0-9][A-Za-z0-9_.-]+$/;
const NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EGRESS_ENV = new Set(["ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]);
const FIXED_ENV: Array<[string, string]> = [
  ["FACTORY_IN", "/factory/in"],
  ["FACTORY_OUT", "/factory/out"],
  ["FACTORY_CTL", "/factory/ctl"],
  ["FACTORY_WORKSPACE", "/workspace"],
  ["FACTORYCTL", "/opt/factory/bin/factoryctl"],
  ["HOME", "/tmp/home"],
  ["PATH", "/opt/factory/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"],
];

export class PodmanError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "PodmanError";
  }
}

function platformName(): string {
  const processLike = (globalThis as { process?: { platform?: string } }).process;
  return processLike?.platform ?? "unknown";
}

function environment(): Record<string, string | undefined> {
  return ((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {});
}

/** Resolve the user-local Windows installation when the parent process has a stale PATH. */
export function resolvePodmanExecutable(configured?: string): string {
  if (configured && configured !== "podman") return configured;
  const env = environment();
  if (env.MAO_PODMAN_EXECUTABLE) return env.MAO_PODMAN_EXECUTABLE;
  if (platformName() !== "win32") return configured ?? "podman";
  const localAppData = env.LOCALAPPDATA;
  if (!localAppData) return configured ?? "podman";
  const root = join(localAppData, "Programs", "Podman");
  for (const version of ["6.2.0", "5.8.10"]) {
    const candidate = join(root, `podman-${version}`, "usr", "bin", "podman.exe");
    if (existsSync(candidate)) return candidate;
  }
  return configured ?? "podman";
}

export async function runCommand(argv: string[], options: CommandOptions = {}): Promise<CommandResult> {
  const bun = (globalThis as { Bun?: { spawn: (argv: string[], options: Record<string, unknown>) => any } }).Bun;
  if (!bun) throw new PodmanError("RUNTIME_UNAVAILABLE", "Bun runtime is required");
  const env = options.inheritEnv === false ? options.env ?? {} : options.env === undefined ? undefined : {
    ...Object.fromEntries(Object.entries(environment()).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    ...options.env,
  };
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (options.logs) {
    const child = spawnLoggedProcess(argv, options.logs, { ...(env === undefined ? {} : { env }), ...(options.stdin ? { stdin: options.stdin } : {}) });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill(9);
    }, timeoutMs);
    try {
      const exitCode = await child.exited;
      if (timedOut) throw new PodmanError("PODMAN_TIMEOUT", "Container runtime command timed out", { executable: argv[0], logsWritten: true });
      return { exitCode, stdout: new Uint8Array(), stderr: new Uint8Array(), logsWritten: true };
    } finally {
      clearTimeout(timer);
    }
  }
  const process = bun.spawn(argv, { stdout: "pipe", stderr: "pipe", ...(options.stdin ? { stdin: "pipe" } : {}), ...(env === undefined ? {} : { env }) });
  if (options.stdin && process.stdin) {
    await process.stdin.write(options.stdin);
    await process.stdin.end();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.all([
        process.exited as Promise<number>,
        new Response(process.stdout).arrayBuffer(),
        new Response(process.stderr).arrayBuffer(),
      ]).then(([exitCode, stdout, stderr]) => ({
        exitCode,
        stdout: new Uint8Array(stdout),
        stderr: new Uint8Array(stderr),
      })),
      new Promise<CommandResult>((_, reject) => {
        timer = setTimeout(() => {
          process.kill();
          reject(new PodmanError("PODMAN_TIMEOUT", "Container runtime command timed out", { executable: argv[0] }));
        }, timeoutMs);
      }),
    ]);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes).trim();
}

function rootlessRecoveryReason(rootless: boolean | null): string {
  return rootless === false
    ? "podman-rootless-required; run as the MAO user and enable the rootless service with systemctl --user enable --now podman.socket"
    : "podman-rootless-unknown; run podman info as the MAO user and enable the rootless service with systemctl --user enable --now podman.socket";
}

export function parseImageId(output: string): string | undefined {
  const matched = /^(?:sha256:)?([0-9a-f]{64})$/.exec(output.trim());
  return matched ? `sha256:${matched[1]}` : undefined;
}

type ImageCommand = (args: string[], options: CommandOptions) => Promise<CommandResult>;
type LocalImage = { id: string; digests: string[]; repositoryDigests: string[]; tags: string[] };

async function inspectImage(command: ImageCommand, reference: string): Promise<LocalImage | undefined> {
  const result = await command(["image", "inspect", "--format", "{{json .}}", reference], { timeoutMs: 60_000 });
  if (result.exitCode !== 0) return undefined;
  try {
    const value = JSON.parse(text(result.stdout));
    const id = typeof value.Id === "string" && parseImageId(value.Id);
    if (!id) return undefined;
    const repositoryDigests: string[] = Array.isArray(value.RepoDigests)
      ? value.RepoDigests.filter((item: unknown) => typeof item === "string" && IMAGE_REF.test(item) && item.includes("@")) : [];
    const digests = [value.Digest, value.Descriptor?.digest, ...repositoryDigests.map((reference) => reference.split("@")[1])]
      .filter((digest): digest is string => typeof digest === "string" && /^sha256:[0-9a-f]{64}$/.test(digest));
    const tags: string[] = Array.isArray(value.RepoTags) ? value.RepoTags.filter((tag: unknown) => typeof tag === "string") : [];
    return { id, digests, repositoryDigests, tags };
  } catch { return undefined; }
}

function imageRepository(reference: string): string {
  return reference.split("@")[0].replace(/:[^/:]+$/, "");
}

function manifestPin(reference: string, image: LocalImage): string | undefined {
  const repository = imageRepository(reference);
  return image.repositoryDigests.find((pin) => imageRepository(pin) === repository)
    ?? (image.digests[0] ? `${repository}@${image.digests[0]}` : undefined);
}

async function retainManagedImage(command: ImageCommand, pin: string, image: LocalImage): Promise<void> {
  if (!MANAGED_IMAGE.test(pin)) return;
  const digest = pin.split("@")[1];
  const alias = `${imageRepository(pin)}:${digest.replace(":", "-")}`;
  if (image.tags.includes(alias)) return;
  const tagged = await command(["tag", image.id, alias], { timeoutMs: 10_000 });
  const retained = tagged.exitCode === 0 ? await inspectImage(command, alias) : undefined;
  if (retained?.id !== image.id || (retained.id !== digest && !retained.digests.includes(digest))) {
    throw new PodmanError("IMAGE_TAG_FAILED", "Managed image retention failed in the configured engine", { pin, alias });
  }
}

async function resolveLocalImage(command: ImageCommand, reference: string): Promise<LocalImage | undefined> {
  const [repository, digest] = reference.split("@");
  const local = await inspectImage(command, reference);
  if (!digest) return local?.id === reference ? local : undefined;
  if (local?.digests.includes(digest)) return local;

  // Local builds and older managed profiles can use a config image ID as the pin.
  const byId = await inspectImage(command, digest);
  if (byId?.id === digest) return byId;
  if (!MANAGED_IMAGE.test(repository)) return undefined;

  // Podman can still find an untagged image by its manifest after a tag moves.
  const listed = await command(["image", "ls", "--all", "--no-trunc", "--filter", `digest=${digest}`, "--format", "{{.ID}}"], { timeoutMs: 10_000 });
  if (listed.exitCode !== 0) return undefined;
  const id = parseImageId(text(listed.stdout).split(/\r?\n/)[0]);
  const detached = id && await inspectImage(command, id);
  return detached && detached.id === id && detached.digests.includes(digest) ? detached : undefined;
}

export async function resolveContainerImage(
  command: ImageCommand, image: string, options: { pull?: boolean; dockerhubMirror?: string } = {},
): Promise<string> {
  if (!IMAGE_REF.test(image)) throw new PodmanError("IMAGE_REF_INVALID", "Invalid image reference", { image });
  const local = await resolveLocalImage(command, image);
  if (local) {
    const pin = local.id === image.split("@")[1] ? manifestPin(image, local) ?? image : image;
    await retainManagedImage(command, pin, local);
    return local.id;
  }
  if (!options.pull || !image.includes("@") || MANAGED_IMAGE.test(image)) {
    throw new PodmanError("IMAGE_NOT_FOUND", "Image was not found in the configured engine", { image });
  }
  const candidate = await resolveDockerHubImage(image, options.dockerhubMirror ? { mirror: options.dockerhubMirror } : {});
  const pulled = await command(["pull", candidate], { timeoutMs: 10 * 60_000 });
  if (pulled.exitCode !== 0) throw new PodmanError("IMAGE_PULL_FAILED", "Image pull failed in the configured engine", { image, candidate, stderr: text(pulled.stderr) });
  const resolved = await inspectImage(command, candidate);
  if (!resolved?.digests.includes(image.split("@")[1])) {
    throw new PodmanError("IMAGE_DIGEST_MISMATCH", "Image digest verification failed in the configured engine", { image, candidate });
  }
  return resolved.id;
}

function assertAbsolutePath(value: string, field: string): void {
  if (!value.startsWith("/") || value.includes("\u0000") || value.toLowerCase().includes("docker.sock")) {
    throw new PodmanError("SANDBOX_SPEC_INVALID", `${field} must be an absolute sandbox path`, { field });
  }
}

function assertWritablePath(value: string): void {
  assertAbsolutePath(value, "writable");
  const banned = ["/factory", "/workspace", "/opt/factory", "/tmp"];
  if (banned.some((root) => value === root || value.startsWith(`${root}/`))) {
    throw new PodmanError("RESOURCES_INVALID", "Writable path overlaps a managed sandbox path", { field: "writable" });
  }
}

function assertSpec(spec: SandboxSpec, allowEgress: boolean): void {
  if (!NAME.test(spec.name)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid sandbox name", { field: "name" });
  if (!IMAGE_REF.test(spec.image)) throw new PodmanError("IMAGE_REF_INVALID", "Invalid image reference", { image: spec.image });
  const network = spec.network ?? "none";
  if (network !== "none" && network !== "egress") throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid network", { field: "network" });
  if (network === "egress" && !allowEgress) throw new PodmanError("EGRESS_UNSUPPORTED", "Egress requires the managed proxy", { network });
  assertAbsolutePath(spec.workdir ?? "/workspace", "workdir");
  if (spec.cpus !== undefined && (!Number.isFinite(spec.cpus) || spec.cpus <= 0)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid CPU limit", { field: "cpus" });
  if (spec.memoryMb !== undefined && (!Number.isInteger(spec.memoryMb) || spec.memoryMb < 1)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid memory limit", { field: "memoryMb" });
  if (spec.pids !== undefined && (!Number.isInteger(spec.pids) || spec.pids < 1)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid pids limit", { field: "pids" });
  if (spec.tmpMb !== undefined && (!Number.isInteger(spec.tmpMb) || spec.tmpMb < 1)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid tmpfs limit", { field: "tmpMb" });
  const targets = new Set<string>();
  for (const mount of spec.mounts) {
    assertAbsolutePath(mount.target, "mount.target");
    if (mount.source.toLowerCase().includes("docker.sock") || mount.source.includes("\u0000")) {
      throw new PodmanError("SANDBOX_SPEC_INVALID", "Unsafe mount source", { field: "mount.source" });
    }
    if (targets.has(mount.target)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Duplicate mount target", { field: "mount.target" });
    targets.add(mount.target);
    if (mount.source.startsWith("volume:")) {
      if (!VOLUME.test(mount.source.slice("volume:".length))) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid volume name", { field: "mount.source" });
    } else if (mount.source.includes(",")) {
      throw new PodmanError("SANDBOX_SPEC_INVALID", "Mount source cannot contain commas", { field: "mount.source" });
    }
  }
  if (spec.workspaceVolume !== undefined) {
    if (!VOLUME.test(spec.workspaceVolume)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid workspace volume", { field: "workspaceVolume" });
    if (targets.has("/workspace")) throw new PodmanError("SANDBOX_SPEC_INVALID", "Workspace mount is duplicated", { field: "workspaceVolume" });
  }
  for (const [key, value] of Object.entries(spec.env ?? {})) {
    if (!ENV_NAME.test(key) || value.includes("\u0000")) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid environment variable", { field: key });
  }
}

export class PodmanProvider implements ContainerProvider {
  readonly name: string = "podman";
  protected readonly clock: Clock;
  private readonly run: CommandRunner;
  private readonly allowUnproxiedEgress: boolean;
  private readonly egressNetwork: string | null;
  private readonly egressEnv: Record<string, string>;
  private readonly executable: string;
  private readonly machine: string | null;
  private readonly platformOverride: string | undefined;
  private readonly relayImage: string | undefined;
  private readonly startForwarder: typeof startEgressForwarder | undefined;
  private readonly dockerhubMirror: string | undefined;

  constructor(options: {
    executable?: string;
    allowUnproxiedEgress?: boolean;
    /** Podman network created and owned by the MAO egress proxy. */
    egressNetwork?: string;
    /** Proxy variables supplied by the managed egress service. */
    egressEnv?: Record<string, string>;
    machine?: string;
    platform?: string;
    runner?: CommandRunner;
    clock?: Clock;
    relayImage?: string;
    startForwarder?: typeof startEgressForwarder;
    dockerhubMirror?: string;
  } = {}) {
    this.executable = resolvePodmanExecutable(options.executable);
    this.allowUnproxiedEgress = options.allowUnproxiedEgress ?? false;
    this.egressNetwork = options.egressNetwork ?? null;
    this.egressEnv = { ...(options.egressEnv ?? {}) };
    for (const [key, value] of Object.entries(this.egressEnv)) {
      if (!EGRESS_ENV.has(key) || value.includes("\u0000")) {
        throw new PodmanError("SANDBOX_SPEC_INVALID", "Only managed proxy environment variables may be configured", { field: `egressEnv.${key}` });
      }
    }
    if (this.egressNetwork !== null && (!NETWORK.test(this.egressNetwork) || this.egressNetwork === "host")) {
      throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid managed egress network", { field: "egressNetwork" });
    }
    this.machine = options.machine ?? null;
    this.platformOverride = options.platform;
    this.run = options.runner ?? runCommand;
    this.clock = options.clock ?? new SystemClock();
    this.relayImage = options.relayImage ?? environment().MAO_EGRESS_RELAY_IMAGE;
    this.startForwarder = options.startForwarder;
    this.dockerhubMirror = options.dockerhubMirror;
  }

  protected command(...args: string[]): string[] {
    return [this.executable, ...args];
  }

  buildRunArgv(spec: SandboxSpec): string[] {
    return this.buildContainerArgv(spec);
  }

  private buildContainerArgv(spec: SandboxSpec, isolated?: ContainerEgress, localOnly = false): string[] {
    if (spec.egressPlan && !isolated) throw this.egressUnavailable(spec);
    const managedEgress = spec.network === "egress" && (isolated !== undefined || this.egressNetwork !== null);
    assertSpec(spec, this.allowUnproxiedEgress || managedEgress);
    const network = isolated?.network ?? (spec.network === "egress" ? (this.egressNetwork ?? "bridge") : "none");
    const tmpMb = spec.tmpMb ?? 256;
    const argv = [
      ...this.command("run"), "--name", spec.name, "--detach", "--init", "--user", "10001:10001",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--pids-limit", String(spec.pids ?? 256),
      "--network", network, "--tmpfs", `/tmp:rw,nosuid,size=${tmpMb}m`,
    ];
    if (isolated || localOnly) argv.push("--pull=never");
    for (const path of spec.writable ?? []) {
      assertWritablePath(path);
      argv.push("--tmpfs", `${path}:rw,nosuid,size=${tmpMb}m,mode=1777`);
    }
    if (spec.shmMb !== undefined) argv.push("--shm-size", `${spec.shmMb}m`);
    if (spec.cpus !== undefined) argv.push("--cpus", String(spec.cpus));
    if (spec.memoryMb !== undefined) argv.push("--memory", `${spec.memoryMb}m`);
    for (const mount of spec.mounts) {
      const source = mount.source.startsWith("volume:") ? mount.source.slice("volume:".length) : mount.source;
      const type = mount.source.startsWith("volume:") ? "volume" : "bind";
      argv.push("--mount", `type=${type},source=${source},target=${mount.target}${mount.readonly ? ",readonly" : ""}`);
    }
    if (spec.workspaceVolume) argv.push("--mount", `type=volume,source=${spec.workspaceVolume},target=/workspace`);
    for (const [key, value] of FIXED_ENV) argv.push("--env", `${key}=${value}`);
    for (const key of Object.keys(spec.env ?? {}).sort()) {
      if (FIXED_ENV.some(([fixed]) => fixed === key)) continue;
      argv.push("--env", `${key}=${spec.env?.[key]}`);
    }
    if (spec.network === "egress" && !isolated) {
      for (const key of Object.keys(this.egressEnv).sort()) {
        if (FIXED_ENV.some(([fixed]) => fixed === key) || Object.prototype.hasOwnProperty.call(spec.env ?? {}, key)) continue;
        argv.push("--env", `${key}=${this.egressEnv[key]}`);
      }
    }
    if (spec.workdir || !spec.useImageCommand) argv.push("--workdir", spec.workdir ?? "/workspace");
    argv.push(spec.image);
    if (spec.servicePort && spec.command?.length) argv.push(...spec.command);
    else if (spec.command?.length) argv.push("/bin/sh", "-c", 'mkdir -p /tmp/home && exec "$@"', "sh", ...spec.command);
    else if (!spec.useImageCommand) argv.push("/bin/sh", "-c", "mkdir -p /tmp/home && exec sleep 2147483647");
    return argv;
  }

  async health(): Promise<RuntimeHealth> {
    const platform = this.platformOverride ?? platformName();
    try {
      const result = await this.run([this.executable, "info", "--format", "json"], { timeoutMs: 10_000 });
      if (result.exitCode !== 0) return { available: false, platform, executable: this.executable, machine: this.machine, rootless: null, reason: text(result.stderr) || "podman-info-failed" };
      let rootless: boolean | null = null;
      try {
        const info = JSON.parse(text(result.stdout)) as { host?: { security?: { rootless?: boolean } } };
        rootless = typeof info.host?.security?.rootless === "boolean" ? info.host.security.rootless : null;
      } catch { /* older Podman can return a non-JSON info response */ }
      if (platform === "linux" && rootless !== true) {
        return { available: false, platform, executable: this.executable, machine: this.machine, rootless, reason: rootlessRecoveryReason(rootless) };
      }
      return { available: true, platform, executable: this.executable, machine: this.machine, rootless };
    } catch (error) {
      return { available: false, platform, executable: this.executable, machine: this.machine, rootless: null, reason: error instanceof Error ? error.message : "podman-unavailable" };
    }
  }

  async ensureReady(): Promise<RuntimeHealth> {
    const current = await this.health();
    if (current.available) return current;
    if (platformName() !== "win32") return current;
    const listed = await this.run([this.executable, "machine", "list", "--format", "json"], { timeoutMs: 15_000 });
    if (listed.exitCode !== 0) return { ...current, reason: text(listed.stderr) || current.reason };
    let machine = this.machine;
    try {
      const rows = JSON.parse(text(listed.stdout)) as Array<{ Name?: string; name?: string }>;
      machine ??= rows[0]?.Name ?? rows[0]?.name ?? null;
    } catch { /* preserve the configured machine when listing is not JSON */ }
    if (!machine) return { ...current, reason: "podman-machine-missing" };
    const started = await this.run([this.executable, "machine", "start", machine], { timeoutMs: 120_000 });
    if (started.exitCode !== 0) return { ...current, machine, reason: text(started.stderr) || "podman-machine-start-failed" };
    return this.health();
  }

  private runImageCommand: ImageCommand = (args, options) => this.run(this.command(...args), options);

  async resolveImage(image: string): Promise<string> {
    return resolveContainerImage(this.runImageCommand, image);
  }

  async ensureImage(image: string): Promise<string> {
    return resolveContainerImage(this.runImageCommand, image, { pull: true, dockerhubMirror: this.dockerhubMirror });
  }

  protected readonly supportsLocalImageIdPins: boolean = false;

  private managedLocalImagePin(reference: string, image: LocalImage): string | undefined {
    return manifestPin(reference, image) ?? (this.supportsLocalImageIdPins ? `${reference.split("@")[0]}@${image.id}` : undefined);
  }

  async findLocalImageWithExecutable(reference: string, executable: string, options?: { managedBun: boolean }): Promise<string | undefined> {
    const pinned = IMAGE_REF.test(reference) && reference.includes("@");
    const image = pinned ? await resolveLocalImage(this.runImageCommand, reference) : await inspectImage(this.runImageCommand, reference);
    if (!image) return undefined;
    const pin = this.managedLocalImagePin(reference, image) ?? (pinned ? reference : undefined);
    if (!pin) return undefined;
    // Both the old tag and detached manifest digests may still refer to the
    // Node-based image. Only enforce migration for mutable managed profiles.
    const probe = options?.managedBun
      ? 'test -x /usr/local/bin/bun && ! command -v node && command -v "$1"'
      : 'command -v "$1"';
    const checked = await this.run(this.command(
      "run", "--rm", "--pull=never", "--network", "none", "--entrypoint", "/bin/sh", image.id,
      "-c", probe, "sh", executable,
    ), { timeoutMs: 15_000 });
    if (checked.exitCode !== 0) return undefined;
    await retainManagedImage(this.runImageCommand, pin, image);
    return pin;
  }

  protected imageBuildPullArgs(): string[] { return ["--pull=missing"]; }

  supportsTcpForward(): boolean { return true; }

  async removeWebInstance(name: string): Promise<void> {
    if (!/^mao-web-[0-9a-f]{44}$/.test(name)) throw new PodmanError("SANDBOX_SPEC_INVALID","Invalid Web Machine instance");
    await this.close(name);
    await removeMachineServicePorts(name,(...args) => this.command(...args),this.run);
  }

  async buildImage(context: string, tag: string, args: Record<string, string> = {}, containerfile?: string): Promise<string> {
    if (!context.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(context)) throw new PodmanError("IMAGE_BUILD_INVALID", "Image build context must be an absolute path", { context });
    if (!/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,127}(:[A-Za-z0-9_.-]{1,64})?$/.test(tag)) throw new PodmanError("IMAGE_BUILD_INVALID", "Invalid image build tag", { tag });
    await this.requireReady();
    const buildArgs = Object.entries(args).flatMap(([key, value]) => ["--build-arg", `${key}=${value}`]);
    const fileArgs = containerfile ? ["--file", containerfile] : [];
    const isolated = tag.startsWith("localhost/mao-managed/web-") ? ["--network=none"] : [];
    const built = await this.run(this.command("build", "--quiet", ...this.imageBuildPullArgs(), ...isolated, ...fileArgs, "--tag", tag, ...buildArgs, context), { timeoutMs: 30 * 60_000 });
    if (built.exitCode !== 0) throw new PodmanError("IMAGE_BUILD_FAILED", `${this.name} image build failed`, { tag, stderr: text(built.stderr) });
    const builtId = parseImageId(text(built.stdout));
    const image = builtId ? await inspectImage(this.runImageCommand, builtId) : undefined;
    const pin = image?.id === builtId && image ? this.managedLocalImagePin(tag, image) : undefined;
    if (!pin || !image) throw new PodmanError("IMAGE_BUILD_FAILED", `${this.name} image digest lookup failed`, { tag });
    await retainManagedImage(this.runImageCommand, pin, image);
    return pin;
  }

  async prepareInjectVolume(image: string, volume: string): Promise<void> {
    if (!VOLUME.test(volume)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid injection volume", { field: "volume" });
    await this.requireReady();
    const resolved = await this.resolveImage(image);
    const created = await this.run(this.command("volume", "create", volume), { timeoutMs: 60_000 });
    if (created.exitCode !== 0) throw new PodmanError("PODMAN_FAILED", `${this.name} volume create failed`, { stderr: text(created.stderr) });
    const init = await this.run([
      ...this.command("run"), "--rm", "--pull=never", "--network", "none", "--user", "10001:10001", "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges", "--mount", `type=volume,source=${volume},target=/opt/operator`, resolved, "/bin/true",
    ], { timeoutMs: 120_000 });
    if (init.exitCode !== 0) {
      await this.removeVolume(volume).catch(() => {});
      throw new PodmanError("PODMAN_FAILED", `${this.name} injection volume initialization failed`, { stderr: text(init.stderr) });
    }
  }

  async open(spec: SandboxSpec): Promise<Sandbox> {
    if (spec.egressPlan && (!this.relayImage || !this.supportsIsolatedEgress() || spec.network !== "egress" || spec.egressPlan.network !== "egress")) {
      throw this.egressUnavailable(spec);
    }
    await this.requireReady();
    const resolved = await this.resolveImage(spec.image);
    const relayImage = spec.egressPlan && this.relayImage ? await this.resolveImage(this.relayImage) : undefined;
    if (spec.workspaceVolume) {
      const volume = await this.run(this.command("volume", "create", spec.workspaceVolume), { timeoutMs: 60_000 });
      if (volume.exitCode !== 0) throw new PodmanError("PODMAN_FAILED", `${this.name} workspace volume creation failed`, { stderr: text(volume.stderr) });
    }
    await this.run(this.command("rm", "-f", spec.name), { timeoutMs: 60_000 });
    let egress: ContainerEgress | undefined;
    let ports: MachineServicePorts | undefined;
    try {
      if (spec.servicePort !== undefined || spec.tcpForward) {
        if (spec.egressPlan || spec.network && spec.network !== "none") throw new PodmanError("SANDBOX_SPEC_INVALID", "Machine service network must be isolated");
        ports = await openMachineServicePorts({ name: spec.name, image: await this.ensureImage(machineBaseImage), web: spec.servicePort,
          database: spec.tcpForward, command: (...args) => this.command(...args), run: this.run });
        egress = ports;
      }
      if (spec.egressPlan && relayImage) {
        await this.run(this.command("rm", "-f", egressRelayName(spec.name)), { timeoutMs: 60_000 });
        egress = await launchEgressRelay({
          name: spec.name, image: relayImage, plan: spec.egressPlan, command: (...args) => this.command(...args),
          run: this.run, startForwarder: this.startForwarder,
        });
      }
      const result = await this.run(this.buildContainerArgv({ ...spec, image: resolved }, egress, true), { timeoutMs: 120_000 });
      if (result.exitCode !== 0) throw new PodmanError("PODMAN_FAILED", `${this.name} run failed`, { stderr: text(result.stderr) });
      return new PodmanSandbox(this, spec.name, egress, ports?.upstreamPort);
    } catch (error) {
      if (egress) {
        await this.close(spec.name).catch(() => {});
        await egress.close().catch(() => {});
      }
      throw error;
    }
  }

  async attach(spec: SandboxSpec): Promise<Sandbox> {
    await this.requireReady();
    const result = await this.run(this.command("inspect", "--format", "{{.State.Running}}", spec.name), { timeoutMs: 30_000 });
    if (result.exitCode !== 0 || text(result.stdout).toLowerCase() !== "true") {
      throw new PodmanError("INSTANCE_LOST", "实例容器不存在或未运行", { sandbox: spec.name });
    }
    return new PodmanSandbox(this, spec.name);
  }

  protected supportsIsolatedEgress(): boolean {
    const env = environment();
    return (this.platformOverride ?? platformName()) === "linux" && !env.CONTAINER_HOST && !env.CONTAINER_CONNECTION;
  }

  private egressUnavailable(spec: SandboxSpec): PodmanError {
    return new PodmanError("EGRESS_UNSUPPORTED", "Registry egress requires a local Linux engine and a pinned MAO_EGRESS_RELAY_IMAGE", { network: spec.network });
  }

  private async requireReady(): Promise<void> {
    const ready = await this.ensureReady();
    if (!ready.available) throw new PodmanError("PODMAN_UNAVAILABLE", `${this.name} runtime is unavailable`, { reason: ready.reason });
  }

  async close(name: string): Promise<void> {
    const result = await this.run(this.command("rm", "-f", name), { timeoutMs: 60_000 });
    if (result.exitCode !== 0 && !text(result.stderr).toLowerCase().includes("no such container")) {
      throw new PodmanError("PODMAN_FAILED", `${this.name} container removal failed`, { name, stderr: text(result.stderr) });
    }
  }

  async alive(name: string): Promise<boolean> {
    const result = await this.run(this.command("inspect", "--format", "{{.State.Running}}", name), { timeoutMs: 30_000 });
    return result.exitCode === 0 && text(result.stdout).toLowerCase() === "true";
  }

  async removeVolume(name: string): Promise<boolean> {
    if (!VOLUME.test(name)) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid volume name", { name });
    const result = await this.run(this.command("volume", "rm", name), { timeoutMs: 60_000 });
    if (result.exitCode === 0) return true;
    if (text(result.stderr).toLowerCase().includes("no such volume")) return false;
    throw new PodmanError("PODMAN_FAILED", `${this.name} volume removal failed`, { name, stderr: text(result.stderr) });
  }

  async reap(jobId: string, attempt: number): Promise<number> {
    const name = `mao-${jobId}-${attempt}`;
    let removed = 0;
    for (const argv of [this.command("rm", "-f", name), this.command("network", "rm", name)]) {
      const result = await this.run(argv, { timeoutMs: 60_000 });
      if (result.exitCode === 0) removed += 1;
    }
    if (this.relayImage && this.supportsIsolatedEgress()) {
      const stopped = await this.run(this.command("rm", "-f", egressRelayName(name)), { timeoutMs: 15_000 });
      if (stopped.exitCode === 0) removed += 1;
    }
    if (await this.removeVolume(`${name}-operator`)) removed += 1;
    return removed;
  }

  async exec(name: string, argv: string[], options: Parameters<Sandbox["exec"]>[1], egress?: ContainerEgress): Promise<ExecResult> {
    if (!argv.length || options.timeoutMs <= 0) throw new PodmanError("SANDBOX_SPEC_INVALID", "Invalid exec request");
    const command = this.command("exec");
    if (options.workdir) command.push("--workdir", options.workdir);
    const requested = options.env ?? {};
    const managed = egress?.env(requested);
    const processEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(managed ?? requested)) {
      if (managed && /^(?:all|http|https|no)_proxy$/i.test(key)) {
        processEnv[key] = value;
        command.push("--env", key);
      } else command.push("--env", `${key}=${value}`);
    }
    command.push(name, ...argv);
    const started = this.clock.monotonic();
    const elapsedMilliseconds = () => Math.round((this.clock.monotonic() - started) * 1000);
    try {
      const result = await this.run(command, { timeoutMs: options.timeoutMs, stdin: options.stdin, logs: { stdout: options.stdout, stderr: options.stderr }, ...(managed ? { env: processEnv } : {}) });
      if (!result.logsWritten) {
        await writeBytes(options.stdout, result.stdout);
        await writeBytes(options.stderr, result.stderr);
      }
      return { exitCode: result.exitCode, timedOut: false, durationMs: elapsedMilliseconds() };
    } catch (error) {
      const diagnostic = error instanceof Error ? error.message : `${this.name} exec failed`;
      if (error instanceof PodmanError && error.detail.logsWritten === true) {
        appendFileSync(options.stderr, `\n${diagnostic}\n`, "utf8");
      } else {
        await writeBytes(options.stdout, new Uint8Array());
        await writeBytes(options.stderr, new TextEncoder().encode(diagnostic));
      }
      if (error instanceof PodmanError && error.code === "PODMAN_TIMEOUT") return { exitCode: null, timedOut: true, durationMs: elapsedMilliseconds() };
      throw error;
    }
  }
}

class PodmanSandbox implements Sandbox {
  private closed = false;
  private closing?: Promise<void>;
  constructor(private readonly provider: PodmanProvider, public readonly name: string, private readonly egress?: ContainerEgress, readonly upstreamPort?: number) {}
  alive(): Promise<boolean> { return this.provider.alive(this.name); }
  async exec(argv: string[], options: Parameters<Sandbox["exec"]>[1]): Promise<ExecResult> {
    if (this.closed) throw new PodmanError("SANDBOX_CLOSED", "Container sandbox is closed", { name: this.name });
    const result = await this.provider.exec(this.name, argv, options, this.egress);
    if (result.timedOut) {
      try { await this.close(); }
      catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        appendFileSync(options.stderr, `\nSandbox cleanup failed: ${detail}\n`, "utf8");
      }
    }
    return result;
  }
  close(): Promise<void> {
    this.closed = true;
    return this.closing ??= this.provider.close(this.name).finally(() => this.egress?.close()).catch((error) => {
      this.closing = undefined;
      throw error;
    });
  }
}

async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
  const bun = (globalThis as { Bun?: { write: (path: string, bytes: Uint8Array) => Promise<number> } }).Bun;
  if (!bun) throw new PodmanError("RUNTIME_UNAVAILABLE", "Bun runtime is required");
  await bun.write(path, bytes);
}
