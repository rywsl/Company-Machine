import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FactoryError } from "../src/legacy/errors";
import { canonicalBytes, digestBytes, randomUuid } from "../src/legacy/foundation";
import supervisor from "./local-supervisor.mjs" with { type: "text" };

export type LocalLaunch = { directory: string; generation: string };
type LaunchSpec = LocalLaunch & { command: string[]; cwd: string; env: Record<string,string>; stdout:string; stderr:string };
type Receipt = {
  fingerprint: string; generation: string; supervisor: number; main?: number; nonce?: string;
  group: "direct" | "windows-job"; started: string; ended?: string; exitCode?: number | null;
  remaining?: number | null; stopped?: boolean; failed?: boolean;
};

function uncertain(): never {
  throw new FactoryError("INSTANCE_UNCONFIRMED", "无法核实本机实例归属或退出状态，已暂停自动重启");
}
const pause = () => new Promise(resolve => setTimeout(resolve, 25));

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
    const path = this.path(name);
    if (!existsSync(path)) return;
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 4096 || info.nlink !== 1) return uncertain();
    const receipt = JSON.parse(readFileSync(path, "utf8")) as Receipt;
    if (receipt.generation !== this.spec.generation || receipt.fingerprint !== this.fingerprint
      || !Number.isSafeInteger(receipt.supervisor) || receipt.supervisor < 1) return uncertain();
    return receipt;
  }

  exit(): Receipt | undefined {
    const receipt = this.receipt("exit");
    if (receipt && (!receipt.ended || (receipt.group === "windows-job" && receipt.remaining !== 0)
      || (receipt.group !== "windows-job" && receipt.group !== "direct"))) return uncertain();
    return receipt;
  }

  async start() {
    const { directory } = this.spec;
    mkdirSync(directory, { mode: 0o700 });
    const env: Record<string, string> = {};
    for (const key of ["PATH", "SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR"]) {
      if (process.env[key]) env[key] = process.env[key]!;
    }
    // The supervisor can outlive publication of its final receipt. A working
    // directory inside the instance would keep that directory locked on Windows.
    const launch = { ...this.spec, directory: resolve(directory), cwd: resolve(this.spec.cwd),
      stdout: resolve(this.spec.stdout), stderr: resolve(this.spec.stderr), fingerprint: this.fingerprint };
    const options = { cwd: dirname(process.execPath), env, detached: true, stdin: Buffer.from(JSON.stringify(launch)),
      stdout: "ignore", stderr: "ignore" } as const;
    const child = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", supervisor], options);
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
