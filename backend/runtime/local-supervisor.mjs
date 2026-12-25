// This process owns the launch handle. Its only post-launch messages are
// a liveness challenge and an irreversible request to stop this generation.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const request = JSON.parse(await Bun.stdin.text());
const { directory, generation, fingerprint, command, cwd, env, stdout, stderr } = request;
const file = name => join(directory, name);
const publish = (name, value) => {
  writeFileSync(file(name + ".next"), JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
  renameSync(file(name + ".next"), file(name));
};
const identity = { generation, fingerprint, supervisor: process.pid, started: new Date().toISOString() };
const stopped = () => existsSync(file("stop"));
const sleep = () => new Promise(resolve => setTimeout(resolve, 25));

// The launcher joins before starting any application code. Opening a job
// by a per-launch nonce avoids acting on a PID after it could have exited.
async function windowsLauncher() {
  const { dlopen, ptr } = await import("bun:ffi");
  const api = dlopen("kernel32.dll", {
    OpenJobObjectW: { args: ["u32", "i32", "ptr"], returns: "ptr" },
    GetCurrentProcess: { returns: "ptr" },
    AssignProcessToJobObject: { args: ["ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["ptr"], returns: "i32" },
  }).symbols;
  const { command, env, cwd, name, receipt } = JSON.parse(await Bun.stdin.text());
  const target = Buffer.from(name + "\0", "utf16le");
  const handle = api.OpenJobObjectW(1, 0, ptr(target));
  if (!handle) throw Error("Missing job");
  const joined = api.AssignProcessToJobObject(handle, api.GetCurrentProcess());
  if (!api.CloseHandle(handle) || !joined) throw Error("Cannot join job");
  const child = Bun.spawn(command, { cwd, env, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const { writeFileSync, renameSync } = await import("node:fs");
  writeFileSync(receipt + ".next", String(child.pid), { flag: "wx", encoding: "utf8" });
  renameSync(receipt + ".next", receipt);
  process.exit(await child.exited);
}

async function createJob() {
  const { dlopen, ptr } = await import("bun:ffi");
  const api = dlopen("kernel32.dll", {
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: "ptr" },
    GetLastError: { returns: "u32" },
    SetInformationJobObject: { args: ["ptr", "i32", "ptr", "u32"], returns: "i32" },
    QueryInformationJobObject: { args: ["ptr", "i32", "ptr", "u32", "ptr"], returns: "i32" },
    TerminateJobObject: { args: ["ptr", "u32"], returns: "i32" },
    CloseHandle: { args: ["ptr"], returns: "i32" },
  }).symbols;
  const name = "Local\\mao-" + crypto.randomUUID();
  const target = Buffer.from(name + "\0", "utf16le");
  const handle = api.CreateJobObjectW(null, ptr(target));
  if (!handle || api.GetLastError() === 183) throw Error("Job not unique");
  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on 64-bit Windows.
  const limits = Buffer.alloc(144);
  limits.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  if (!api.SetInformationJobObject(handle, 9, ptr(limits), limits.length)) throw Error("Job limit unavailable");
  return {
    name,
    async dispose() {
      try {
        if (!api.TerminateJobObject(handle, 137)) throw Error("Job termination failed");
        const accounting = Buffer.alloc(48);
        for (let i = 0; i < 200; i++) {
          if (!api.QueryInformationJobObject(handle, 1, ptr(accounting), accounting.length, null)) break;
          if (accounting.readUInt32LE(40) === 0) return;
          await sleep();
        }
        throw Error("Job still occupied");
      } finally {
        api.CloseHandle(handle);
      }
    }
  };
}

let child, job, main, exitCode = null, lastChallenge;
let failed = false;
try {
  mkdirSync(join(directory, "home"), { mode: 0o700 });
  if (command.length && !stopped()) {
    if (process.platform === "win32") job = await createJob();
    const out = openSync(stdout, "a");
    try {
      const err = openSync(stderr, "a");
      try {
        child = job ? Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", "(" + windowsLauncher.toString() + ")()"], {
          stdin: Buffer.from(JSON.stringify({ command, env, cwd, name: job.name, receipt: file("main") })),
          stdout: out, stderr: err,
        }) : Bun.spawn(command, { cwd, env, stdin: "ignore", stdout: out, stderr: err });
      } finally { closeSync(err); }
    } finally { closeSync(out); }
    if (job) {
      for (let i = 0; i < 400 && child.exitCode === null && !existsSync(file("main")) && !stopped(); i++) await sleep();
      if (!existsSync(file("main"))) throw Error("Launcher did not start");
      main = Number(readFileSync(file("main"), "utf8"));
    } else main = child.pid;
  }
  if (!stopped()) {
    publish("running", { ...identity, main, group: job ? "windows-job" : "direct" });
    while (!stopped() && (!child || child.exitCode === null)) {
      if (existsSync(file("challenge"))) {
        const nonce = readFileSync(file("challenge"), "utf8");
        if (nonce !== lastChallenge && /^[0-9a-f-]{36}$/.test(nonce)) {
          publish("reply", { ...identity, main, nonce });
          lastChallenge = nonce;
        }
      }
      await sleep();
    }
  }
} catch { failed = true; }
try {
  if (child?.exitCode === null) child.kill(9);
  if (child) exitCode = await child.exited;
  if (job) await job.dispose();
  publish("exit", { ...identity, main, exitCode, failed, stopped: stopped(), ended: new Date().toISOString(),
    group: job ? "windows-job" : "direct", remaining: job ? 0 : null });
} catch {
  // A failed cleanup must never be reported as a confirmed stop.
  process.exitCode = 1;
}
