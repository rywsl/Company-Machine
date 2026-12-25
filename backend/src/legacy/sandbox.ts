import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ContainerProvider, RuntimeHealth, Sandbox, SandboxSpec } from "../../runtime/podman";
import { LocalSupervisor, startOwnedLocal, waitForOwnedExit, type OwnedProcess } from "../../runtime/local-supervision";
import { FactoryError } from "./errors";
import { randomUuid, SystemClock, type Clock } from "./foundation";
import { startLocalSandboxEgress, type SandboxEgress, type StartSandboxForwarder } from "./sandbox-egress";

export type LocalCommandMap = Record<string, string[]>;

export function sandboxResources(value: unknown): Pick<SandboxSpec, "cpus" | "memoryMb" | "shmMb" | "tmpMb" | "pids" | "writable"> {
  const invalid = (field: string): never => { throw new FactoryError("RESOURCES_INVALID", "资源声明不合法", { field }); };
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return invalid("resources");
  const resources = value as Record<string, unknown>;
  const positiveInteger = (field: string): number | undefined => {
    const amount = resources[field];
    if (amount === undefined || amount === null) return undefined;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 1) return invalid(field);
    return amount;
  };
  let cpus: number | undefined;
  if (resources.cpus !== undefined && resources.cpus !== null) {
    if (typeof resources.cpus !== "number" && typeof resources.cpus !== "string") return invalid("cpus");
    cpus = Number(resources.cpus);
    if (!Number.isFinite(cpus) || cpus <= 0) return invalid("cpus");
  }
  let memoryMb: number | undefined;
  if (resources.memory !== undefined && resources.memory !== null) {
    const memory = /^([0-9]+)(Mi|M|MB|Gi|G|GB)$/.exec(String(resources.memory));
    if (!memory) return invalid("memory");
    memoryMb = Number(memory[1]) * (memory[2].startsWith("G") ? 1024 : 1);
    if (!Number.isSafeInteger(memoryMb) || memoryMb < 1) return invalid("memory");
  }
  const writable = resources.writable;
  if (writable !== undefined && (!Array.isArray(writable) || writable.some((entry) => typeof entry !== "string") || new Set(writable).size !== writable.length)) {
    return invalid("writable");
  }
  return { cpus, memoryMb, shmMb: positiveInteger("shm_mb"), tmpMb: positiveInteger("tmp_mb"), pids: positiveInteger("pids"), writable };
}

const inheritedKeys = ["PATH", "SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"];
const virtualEnvironment = {
  FACTORY_IN: "/factory/in",
  FACTORY_OUT: "/factory/out",
  FACTORY_CTL: "/factory/ctl",
  FACTORY_WORKSPACE: "/workspace",
  FACTORY_INSTANCE_CTL: "/factory/instance/ctl",
  FACTORY_STATE: "/factory/state",
};

function replacePath(value: string, mappings: Array<[string, string]>): string {
  const normalized = value.replaceAll("\\", "/");
  for (const [virtual, host] of mappings) {
    if (normalized !== virtual && !normalized.startsWith(virtual + "/")) continue;
    const suffix = normalized.slice(virtual.length).split("/").filter(Boolean);
    if (suffix.includes("..")) throw new FactoryError("SANDBOX_SPEC_INVALID", "Local path escapes its mount");
    return join(host, ...suffix);
  }
  return value;
}
function mapping(spec: SandboxSpec): Array<[string, string]> {
  return spec.mounts.filter((mount) => !mount.source.startsWith("volume:")).map((mount): [string, string] => [mount.target, resolve(mount.source)])
    .sort(([a], [b]) => b.length - a.length);
}

export class LocalProvider implements ContainerProvider {
  readonly name = "local";
  private readonly active = new Map<string, Set<LocalSandboxImpl>>();
  constructor(readonly commands: LocalCommandMap = {}, private readonly startEgress?: StartSandboxForwarder, private readonly clock: Clock = new SystemClock()) {}
  buildRunArgv(spec: SandboxSpec): string[] { return Object.hasOwn(this.commands, spec.image) ? this.commands[spec.image] : []; }
  async ensureReady(): Promise<RuntimeHealth> {
    const runtime = { platform: process.platform, executable: process.execPath, machine: null, rootless: null };
    if (!existsSync(process.execPath)) return { ...runtime, available: false, reason: "bun-executable-unavailable" };
    try {
      const probe = mkdtempSync(join(tmpdir(), "mao-ready-"));
      rmSync(probe, { recursive: true, force: true });
      return { ...runtime, available: true };
    } catch {
      return { ...runtime, available: false, reason: "local-scratch-unavailable" };
    }
  }
  async health(): Promise<RuntimeHealth> { return this.ensureReady(); }
  async open(spec: SandboxSpec): Promise<Sandbox> {
    const egress = await startLocalSandboxEgress(spec, this.startEgress);
    try {
      const sandbox = new LocalSandboxImpl(spec, this.commands, this.clock, egress);
      await sandbox.initialize(false);
      return this.track(sandbox);
    }
    catch (error) { await egress?.close(); throw error; }
  }
  async attach(spec: SandboxSpec): Promise<Sandbox> {
    if (!spec.localLaunch || spec.egressPlan || spec.network === "egress") {
      throw new FactoryError("INSTANCE_UNCONFIRMED", "缺少可核实的本机监督记录或尚未恢复出网授权");
    }
    const sandbox = new LocalSandboxImpl(spec, this.commands, this.clock);
    await sandbox.initialize(true);
    return this.track(sandbox);
  }
  private track(sandbox: LocalSandboxImpl) {
    const entries = this.active.get(sandbox.name) ?? new Set<LocalSandboxImpl>();
    this.active.set(sandbox.name, entries);
    entries.add(sandbox);
    sandbox.onClosed = () => {
      entries.delete(sandbox);
      if (entries.size === 0) this.active.delete(sandbox.name);
    };
    return sandbox;
  }
  async resolveImage(image: string): Promise<string> { return image; }
  async prepareInjectVolume(_image: string, _volume: string): Promise<void> {}
  async removeVolume(_name: string): Promise<boolean> { return false; }
  async reap(jobId: string, attempt: number): Promise<number> {
    const owned = [...(this.active.get(`mao-${jobId}-${attempt}`) ?? [])];
    await Promise.all(owned.map(resource => resource.close()));
    return owned.length;
  }
}

class LocalSandboxImpl implements Sandbox {
  private readonly children = new Set<OwnedProcess>();
  private lastExit?: Awaited<ReturnType<OwnedProcess["wait"]>>;
  private closing?: Promise<void>;
  private mainExited = false;
  private readonly home: string;
  private supervisor?: LocalSupervisor;
  onClosed?: () => void;
  constructor(private readonly spec: SandboxSpec, private readonly commands: LocalCommandMap, private readonly clock: Clock, private readonly egress?: SandboxEgress) {
    this.home = spec.localLaunch ? join(spec.localLaunch.directory, "home") : mkdtempSync(join(tmpdir(), "mao-local-"));
  }

  async initialize(attach: boolean) {
    const spec = this.spec;
    if (spec.localLaunch) {
      const mappings = mapping(spec);
      const cwd = replacePath(spec.workdir ?? "/workspace", mappings);
      const logs = join(dirname(spec.localLaunch.directory), "logs");
      const environment = this.environment(mappings);
      this.supervisor = new LocalSupervisor({ ...spec.localLaunch, cwd,
        command: spec.command?.length ? this.command(spec.command, mappings) : [],
        env: this.egress?.env(environment) ?? environment,
        stdout: join(logs, "main.stdout"), stderr: join(logs, "main.stderr") });
      if (!attach) {
        mkdirSync(logs, { recursive: true });
        await this.supervisor.start();
      }
      return;
    }
    if (spec.command?.length) {
      try { await this.startMain(spec.command); }
      catch (error) {
        if (error instanceof FactoryError && error.code==="INSTANCE_UNCONFIRMED") throw error;
        rmSync(this.home, { recursive: true, force: true });
        throw error;
      }
    }
  }

  get name(): string { return this.spec.name; }
  alive(): boolean | Promise<boolean> { return !this.closing && !this.mainExited && (this.supervisor?.alive() ?? true); }
  stopReceipt() { return this.supervisor ? this.supervisor.exit() : this.lastExit; }
  private command(argv: string[], mappings: Array<[string, string]>): string[] {
    const prefix = Object.hasOwn(this.commands, argv[0]) ? this.commands[argv[0]]
      : argv[0] === "bun" ? [process.execPath, "--no-env-file", ...(argv[1] === "run" ? ["--bun"] : [])] : [replacePath(argv[0], mappings)];
    return [...prefix, ...argv.slice(1).map(item => replacePath(item, mappings))];
  }
  async exec(argv: string[], options: Parameters<Sandbox["exec"]>[1]) {
    if (this.closing || this.mainExited || (this.supervisor && (!await this.supervisor.alive() || this.closing))) throw new FactoryError("SANDBOX_CLOSED", "Local sandbox is closed", { name: this.name });
    if (!argv.length || !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs>2147483647)
      throw new FactoryError("SANDBOX_SPEC_INVALID", "Invalid local exec request");
    const mappings = mapping(this.spec);
    let command = this.command(argv, mappings);
    // The installed factoryctl is a shebang script without a Windows extension.
    // Bun can execute it directly on POSIX, while Windows requires an explicit
    // runtime invocation when the local provider maps the container path.
    if (process.platform === "win32" && command.length > 0 && /(?:^|[\\/])factoryctl$/i.test(command[0]) && existsSync(command[0])) {
      command = [Bun.argv[0], ...command];
    }
    const environment = this.environment(mappings, options.env);
    const mappedWorkdir = replacePath(options.workdir ?? this.spec.workdir ?? "/workspace", mappings);
    const workdir = existsSync(mappedWorkdir) ? mappedWorkdir : dirname(resolve(options.stdout));
    const started = this.clock.monotonic();
    // Even a timeout before process creation has two empty result streams.
    for (const log of [options.stdout,options.stderr]) {
      mkdirSync(dirname(log),{recursive:true});
      writeFileSync(log,"",{mode:0o600,encoding:"utf8"});
    }
    const generation = randomUuid();
    const directory = join(this.home,"exec-"+generation);
    const child = startOwnedLocal({command,generation,directory,cwd:workdir,env:this.egress?.env(environment)??environment,
      stdout:options.stdout,stderr:options.stderr,stdin:options.stdin,timeoutMs:options.timeoutMs});
    this.children.add(child);
    try {
      const {exitCode,timedOut,receipt} = await waitForOwnedExit(child,options.timeoutMs);
      this.lastExit = receipt;
      this.children.delete(child);
      rmSync(directory,{recursive:true,force:true,maxRetries:3});
      return { exitCode, timedOut, durationMs: Math.round((this.clock.monotonic() - started) * 1000) };
    } catch (error) {
      this.mainExited = true;
      throw error;
    }
  }

  private environment(mappings: Array<[string, string]>, overrides?: Record<string, string>): Record<string, string> {
    const environment: Record<string, string> = {};
    for (const key of inheritedKeys) {
      const value = process.env[key];
      if (typeof value === "string") environment[key] = value;
    }
    Object.assign(environment, { HOME: this.home, USERPROFILE: this.home, TEMP: this.home, TMP: this.home, TMPDIR: this.home });
    for (const [key, value] of Object.entries({ ...this.spec.env, ...overrides })) environment[key] = replacePath(value, mappings);
    for (const [key, value] of Object.entries(virtualEnvironment)) environment[key] = replacePath(value, mappings);
    const factoryctl = replacePath("/opt/factory/bin/factoryctl", mappings);
    if (factoryctl !== "/opt/factory/bin/factoryctl") environment.FACTORYCTL = factoryctl;
    return environment;
  }

  private async startMain(argv: string[]) {
    const mappings = mapping(this.spec);
    let command = this.command(argv, mappings);
    if (process.platform === "win32" && command.length > 0 && /(?:^|[\\/])factoryctl$/i.test(command[0]) && existsSync(command[0])) command = [Bun.argv[0], ...command];
    const environment = this.environment(mappings);
    const workdir = replacePath(this.spec.workdir ?? "/workspace", mappings);
    const logRoot = resolve(this.spec.mounts.find((mount) => mount.target === "/factory/ctl")?.source ?? this.home);
    mkdirSync(logRoot, { recursive: true });
    const child = startOwnedLocal({command,generation:this.name,directory:join(this.home,"main"),
      stdout:join(logRoot,"main.stdout"),stderr:join(logRoot,"main.stderr"),
      cwd:existsSync(workdir) ? workdir : logRoot,env:this.egress?.env(environment) ?? environment});
    this.children.add(child);
    try { await child.ready(); }
    catch (error) { child.stop(); await child.wait(); throw error; }
    void child.wait().then(receipt=>{this.lastExit=receipt;this.mainExited=true;},()=>{this.mainExited=true;});
  }

  close(): Promise<void> {
    return this.closing ??= this.closeResources().catch(error => { this.closing = undefined; this.mainExited = true; throw error; });
  }

  private async closeResources(): Promise<void> {
    const children = [...this.children];
    for (const child of children) child.stop();
    const results = await Promise.allSettled([this.supervisor?.close(), this.egress?.close(), ...children.map((child) => child.wait())]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    this.children.clear();
    rmSync(this.home, { recursive: true, force: true, maxRetries: 3 });
    this.onClosed?.();
  }
}
