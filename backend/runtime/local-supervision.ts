import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FactoryError } from "../src/legacy/errors";
import { canonicalBytes, digestBytes, randomUuid, SystemClock, type Clock } from "../src/legacy/foundation";
import supervisor from "./local-supervisor.mjs" with { type: "text" };

export type LocalLaunch = { directory: string; generation: string };
type LaunchSpec = LocalLaunch & { command: string[]; cwd: string; env: Record<string,string>; stdout:string; stderr:string };
type Receipt = {
  fingerprint: string; generation: string; supervisor: number; main?: number; nonce?: string;
  group: "direct" | "windows-job"; started: string; ended?: string; exitCode?: number | null;
  remaining?: number | null; stopped?: boolean; failed?: boolean; timedOut?: boolean;
};

function uncertain(): never {
  throw new FactoryError("INSTANCE_UNCONFIRMED", "无法核实本机实例归属或退出状态，已暂停自动重启");
}
const pause = () => new Promise(resolve => setTimeout(resolve, 25));

const supervisorCommand = [process.execPath, "--no-env-file", "--no-install", "-e", supervisor];
function supervisorOptions() {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return { cwd: dirname(process.execPath), env, windowsHide: true, stdout: "ignore", stderr: "ignore" } as const;
}

function receiptAt(path: string): Receipt | undefined {
  if (!existsSync(path)) return;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 4096 || info.nlink !== 1) return uncertain();
    const receipt = JSON.parse(readFileSync(path, "utf8")) as Receipt;
    if (!Number.isSafeInteger(receipt.supervisor) || receipt.supervisor < 1) return uncertain();
    return receipt;
  } catch { return uncertain(); }
}

function checkedExit(receipt: Receipt) {
  if (!receipt.ended || (receipt.group === "windows-job" && receipt.remaining !== 0)
    || (receipt.group !== "windows-job" && receipt.group !== "direct")) return uncertain();
  return receipt;
}

/** An owner-bound launch can never be adopted. Recovery needs only the
 * original identity and terminal receipt, never argv, credentials or PID kills. */
export function ownedLocalExit({directory,generation}: LocalLaunch) {
  if (!lstatSync(directory).isDirectory()) return uncertain();
  const launch = receiptAt(join(directory,"launch"));
  const exit = receiptAt(join(directory,"exit"));
  if (!launch || launch.generation !== generation || !/^sha256:[0-9a-f]{64}$/.test(launch.fingerprint)
    || !exit || exit.generation !== generation || exit.fingerprint !== launch.fingerprint || exit.supervisor !== launch.supervisor
    || (process.platform === "win32" && exit.main !== undefined && exit.group !== "windows-job")) return uncertain();
  return checkedExit(exit);
}

export type OwnedProcess = {
  alive(): boolean;
  ready(): Promise<void>;
  stop(): void;
  wait(): Promise<Receipt>;
};

type OwnedLaunch = LocalLaunch & {
  command: string[]; cwd: string; env: Record<string,string>; stdout?: string; stderr?: string; stdin?: Uint8Array;
  timeoutMs?:number;
};

export function startOwnedLocal(spec: OwnedLaunch, hostClock:Clock=new SystemClock()): OwnedProcess {
  const {command, generation, env, stdin} = spec;
  // Absolute host time is shared with the launcher, independent of simulated
  // business clocks used for retry and allocation scheduling.
  const deadlineMs=spec.timeoutMs===undefined?undefined:hostClock.now().getTime()+spec.timeoutMs;
  const directory = resolve(spec.directory), cwd = resolve(spec.cwd);
  const stdout = spec.stdout ? resolve(spec.stdout) : null, stderr = spec.stderr ? resolve(spec.stderr) : null;
  const fingerprint = digestBytes(canonicalBytes(["mao.owned-launch/1",generation,command,cwd,stdout,stderr]));
  const options = supervisorOptions();
  options.env.MAO_OWNER_PIPE = "1";
  mkdirSync(directory,{mode:0o700});
  // Stay alive long enough to dispose the job and publish proof on pipe
  // loss, including when the Windows controller itself terminates abruptly.
  const ownedOptions = {...options, stdin:"pipe", detached:true} as const;
  const child = Bun.spawn(supervisorCommand, ownedOptions);
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired!: () => void;
  const deadline = new Promise<void>(resolve => { expired = resolve; });
  function stop() {
    if (stopping) return;
    stopping = true;
    if (child.exitCode === null) timer = setTimeout(expired,10_000);
    try { child.stdin!.end(); } catch { /* Termination still requires a receipt. */ }
  }
  const exited = child.exited.finally(() => { stop(); clearTimeout(timer); });
  try {
    writeFileSync(join(directory,"launch"),JSON.stringify({generation,fingerprint,supervisor:child.pid}),
      {flag:"wx",mode:0o600,encoding:"utf8"});
    child.stdin!.write(JSON.stringify({command,generation,env,directory,cwd,stdout,stderr,fingerprint,truncate:true,deadlineMs,
      ...(stdin && {input:Buffer.from(stdin).toString("base64")})}) + "\n");
    void Promise.resolve(child.stdin!.flush()).catch(stop);
  } catch (error) { stop(); throw error; }
  const alive = ()=>!stopping && child.exitCode===null;
  let confirmed: Receipt | undefined;
  return {
    alive,
    async ready() {
      for (let i=0;i<400 && alive();i++) {
        const running = receiptAt(join(directory,"running"));
        if (running) {
          if (running.fingerprint!==fingerprint || running.generation!==generation || running.supervisor!==child.pid ||
              !running.main || (process.platform==="win32" && running.group!=="windows-job")) return uncertain();
          return;
        }
        await pause();
      }
      throw new FactoryError("INSTANCE_DIED","本机主进程未能确认启动");
    },
    stop,
    async wait() {
      if (await Promise.race([exited,deadline]) !== 0) return uncertain();
      return confirmed ??= ownedLocalExit({directory,generation});
    },
  };
}

/** Wait for the supervisor to release the generation before using a result,
 * returning a timeout, or propagating cancellation to the scheduler. */
export async function runOwnedLocal(spec:OwnedLaunch, timeoutMs:number, signal?:AbortSignal) {
  signal?.throwIfAborted();
  const child = startOwnedLocal({...spec,timeoutMs});
  return waitForOwnedExit(child,timeoutMs,signal);
}

export async function waitForOwnedExit(child:OwnedProcess, timeoutMs:number, signal?:AbortSignal) {
  let timedOut = false;
  const timer = setTimeout(()=>{timedOut=true;child.stop();},timeoutMs);
  signal?.addEventListener("abort",child.stop,{once:true});
  try {
    const receipt = await child.wait();
    signal?.throwIfAborted();
    timedOut ||= receipt.timedOut === true;
    if (!timedOut && (receipt.failed || receipt.stopped || !receipt.main)) return uncertain();
    return {exitCode:timedOut ? null : receipt.exitCode ?? null,timedOut,receipt};
  } finally {
    signal?.removeEventListener("abort",child.stop);
    clearTimeout(timer);
  }
}

/** Launch once. Reattachment uses an active challenge, never a process name,
 * old heartbeat or a recycled PID. Exit receipts remain after HOME removal. */
export class LocalSupervisor {
  private readonly fingerprint: string;
  private probing?: Promise<boolean>;

  constructor(private readonly spec: LaunchSpec) {
    this.fingerprint = digestBytes(canonicalBytes(["mao.local-launch/1", spec.generation, spec.command, spec.cwd, spec.stdout, spec.stderr]));
  }
  private path(name: string) { return join(this.spec.directory, name); }

  private receipt(name: string): Receipt | undefined {
    const receipt = receiptAt(this.path(name));
    if (receipt && (receipt.generation !== this.spec.generation || receipt.fingerprint !== this.fingerprint)) return uncertain();
    return receipt;
  }

  exit(): Receipt | undefined {
    const receipt = this.receipt("exit");
    return receipt && checkedExit(receipt);
  }

  async start() {
    const { directory } = this.spec;
    mkdirSync(directory, { mode: 0o700 });
    // The supervisor can outlive publication of its final receipt. A working
    // directory inside the instance would keep that directory locked on Windows.
    const launch = { ...this.spec, directory: resolve(directory), cwd: resolve(this.spec.cwd),
      stdout: resolve(this.spec.stdout), stderr: resolve(this.spec.stderr), fingerprint: this.fingerprint };
    const options = { ...supervisorOptions(), detached: true, stdin: Buffer.from(JSON.stringify(launch)) };
    const child = Bun.spawn(supervisorCommand, options);
    (child as typeof child & { unref(): void }).unref();
    for (let i = 0; i < 400; i++) {
      if (this.exit()) throw new FactoryError("INSTANCE_DIED", "本机主进程启动时已退出");
      if (this.receipt("running")) return;
      if (child.exitCode !== null) break;
      await pause();
    }
    return uncertain();
  }

  alive() {
    return this.probing ??= this.challenge().finally(() => { this.probing = undefined; });
  }

  private async challenge(): Promise<boolean> {
    if (this.exit()) return false;
    const running = this.receipt("running");
    if (!running || !lstatSync(this.spec.directory).isDirectory() || existsSync(this.path("stop"))) return uncertain();
    const nonce = randomUuid();
    const challenge = this.path("challenge-" + nonce);
    const replyName = "reply-" + nonce;
    writeFileSync(challenge, nonce, { encoding:"utf8", flag:"wx", mode:0o600 });
    try {
      for (let i = 0; i < 80; i++) {
        if (this.exit()) return false;
        const reply = this.receipt(replyName);
        if (reply?.nonce === nonce && reply.supervisor === running.supervisor && reply.main === running.main
          && reply.started === running.started && !existsSync(this.path("stop"))) return true;
        await pause();
      }
      return uncertain();
    } finally {
      rmSync(challenge,{force:true});
      rmSync(this.path(replyName),{force:true});
    }
  }

  async close() {
    if (this.exit()) return;
    if (!existsSync(this.path("stop")) && await this.alive()) {
      try { writeFileSync(this.path("stop"), this.spec.generation, { encoding: "utf8", flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; }
    }
    for (let i = 0; i < 400; i++) {
      if (this.exit()) return;
      await pause();
    }
    return uncertain();
  }
}
