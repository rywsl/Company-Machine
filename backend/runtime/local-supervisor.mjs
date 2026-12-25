// This process owns the launch handle. Its only post-launch messages are
// a liveness challenge and an irreversible request to stop this generation.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Owner-bound machines keep the *supervisor's* input pipe open. The program
// gets its own stdin, so a child cannot consume (or keep alive) the lease.
let ownerGone = false;
async function readLaunch() {
  if (!process.env.MAO_OWNER_PIPE) return JSON.parse(await Bun.stdin.text());
  const reader = Bun.stdin.stream().getReader();
  const chunks = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw Error("Owner left before launch");
    chunks.push(value);
    const end = value.indexOf(10);
    if (end < 0) continue;
    if (end !== value.length - 1) throw Error("Invalid launch");
    const detach = () => { ownerGone = true; };
    void reader.read().then(detach, detach);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
}
const request = await readLaunch();
const { directory, generation, fingerprint, command, cwd, env, stdout, stderr, input } = request;
const file = name => join(directory, name);
const publish = (name, value) => {
  writeFileSync(file(name + ".next"), JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
  renameSync(file(name + ".next"), file(name));
};
const identity = { generation, fingerprint, supervisor: process.pid, started: new Date().toISOString() };
const expired = () => request.deadlineMs !== undefined && Date.now() >= request.deadlineMs;
const stopped = () => ownerGone || expired() || existsSync(file("stop"));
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
  const { command, env, cwd, name, receipt, input, deadlineMs } = JSON.parse(await Bun.stdin.text());
  const target = Buffer.from(name + "\0", "utf16le");
  const handle = api.OpenJobObjectW(1, 0, ptr(target));
  if (!handle) throw Error("Missing job");
  const joined = api.AssignProcessToJobObject(handle, api.GetCurrentProcess());
  if (!api.CloseHandle(handle) || !joined) throw Error("Cannot join job");
  if (deadlineMs !== undefined && Date.now() >= deadlineMs) process.exit(124);
  const child = Bun.spawn(command, { cwd, env, windowsHide: true,
    stdin: input ? Buffer.from(input,"base64") : "ignore", stdout: "inherit", stderr: "inherit" });
  const { writeFileSync, renameSync } = await import("node:fs");
  writeFileSync(receipt + ".next", String(child.pid), { flag: "wx", encoding: "utf8" });
  renameSync(receipt + ".next", receipt);
  const code = await child.exited;
  process.exit(child.signalCode || code === null ? 137 : code);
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

let child, job, main, exitCode = null;
let failed = false;
try {
  mkdirSync(join(directory, "home"), { mode: 0o700 });
  if (command.length && !stopped()) {
    if (process.platform === "win32") job = await createJob();
    const out = stdout ? openSync(stdout, request.truncate ? "w" : "a") : "ignore";
    try {
      const err = stderr ? openSync(stderr, request.truncate ? "w" : "a") : "ignore";
      try {
        child = job ? Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", "(" + windowsLauncher.toString() + ")()"], {
          stdin: Buffer.from(JSON.stringify({ command, env, cwd, input, deadlineMs:request.deadlineMs, name: job.name, receipt: file("main") })),
          stdout: out, stderr: err, windowsHide: true,
        }) : Bun.spawn(command, { cwd, env, windowsHide: true, stdin: input ? Buffer.from(input,"base64") : "ignore", stdout: out, stderr: err });
      } finally { if (typeof err === "number") closeSync(err); }
    } finally { if (typeof out === "number") closeSync(out); }
    if (job) {
      for (let i = 0; i < 400 && child.exitCode === null && !existsSync(file("main")) && !stopped(); i++) await sleep();
      if (!existsSync(file("main"))) throw Error("Launcher did not start");
      main = Number(readFileSync(file("main"), "utf8"));
    } else main = child.pid;
  }
  if (!stopped()) {
    publish("running", { ...identity, main, group: job ? "windows-job" : "direct" });
    while (!stopped() && (!child || child.exitCode === null && !child.signalCode)) {
      for (const path of readdirSync(directory)) {
        if (!/^challenge-[0-9a-f-]{36}$/.test(path)) continue;
        const nonce = path.slice("challenge-".length);
        if (!existsSync(file("reply-" + nonce))) publish("reply-" + nonce, { ...identity, main, nonce });
      }
      await sleep();
    }
  }
} catch { failed = true; }
try {
  if (child?.exitCode === null) child.kill(9);
  if (child) {
    exitCode = await child.exited;
    if (child.signalCode) exitCode = null;
  }
  if (job) await job.dispose();
  publish("exit", { ...identity, main, exitCode, failed, stopped: stopped(), timedOut: expired(), ended: new Date().toISOString(),
    group: job ? "windows-job" : "direct", remaining: job ? 0 : null });
} catch {
  // A failed cleanup must never be reported as a confirmed stop.
  process.exitCode = 1;
}
// A completed one-shot must not wait for the controller to close its pipe.
if (process.env.MAO_OWNER_PIPE) process.exit(process.exitCode ?? 0);
