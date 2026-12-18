import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { machineBaseImage } from "../../backend/runtime/machine-service-ports";

export interface ExecutionJob {
  skill: { key: string; summary: string; applicability: string; files: { path: string; content: string }[] };
  start: Record<string, unknown>;
  repair: boolean;
  savedVersionId?: string;
  priorScriptId?: string;
  brokenSource?: string;
  container?: string;
  image?: string;
}
export type ExecutionCheck = { name: string; passed: boolean; detail?: string };
export type ExecutionResult = { passed: boolean; checks: ExecutionCheck[]; unavailable?: boolean };
export const executionChecks = ["original", "unseen", "existing", "missing", "limited", "sync", "async"] as const;

const failure = (name: string, detail: string, unavailable = false): ExecutionResult =>
  ({ passed: false, checks: [{ name, passed: false, detail }], unavailable });

// A replay remaps the accepted launch to fresh local identities. Reject a different choice before rebinding.
export function checkExecutionJob({ skill, start, repair, savedVersionId, priorScriptId }: ExecutionJob) {
  if (!skill || !Array.isArray(skill.files) || !skill.files.length || typeof repair !== "boolean"
    || !start || typeof start.requestId !== "string" || !start.requestId.trim() || start.requestId.length > 192
    || start.entry !== undefined && typeof start.entry !== "string") return "invalid_launch";
  if (typeof start.versionId !== "string" || !start.versionId.trim()
    || savedVersionId !== undefined && start.versionId !== savedVersionId) return "wrong_version";
  if (start.resumeFrom !== undefined && start.resumeFrom !== false
    && (!repair || typeof start.resumeFrom !== "string" || !start.resumeFrom.trim()
      || priorScriptId !== undefined && start.resumeFrom !== priorScriptId)) return "wrong_checkpoint";
}

/** No host repository, model key, command, network or writable host mount crosses this boundary. */
export function executionArgv(directory: string, name: string, image: string) {
  if (/[,\r\n]/.test(directory) || !/^[a-zA-Z0-9][\w.:/@-]{0,255}$/.test(image)) throw Error("invalid_container_settings");
  return ["run", "--name", name, "--rm", "--pull", "never", "--network", "none", "--read-only",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000",
    "--memory", "768m", "--cpus", "1", "--pids-limit", "100",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m,mode=1777", "--workdir", "/tmp",
    "--mount", "type=bind,source=" + directory + ",target=/work,readonly", "--interactive",
    "--entrypoint", "/usr/bin/env", image, "-i", "HOME=/tmp", "PATH=/usr/local/bin:/usr/bin:/bin",
    "bun", "--no-env-file", "/work/guest.js"];
}

/** Do not accept partial, duplicated or malformed evidence as a successful execution. */
export function executionEvidence(raw: string): ExecutionResult {
  try {
    const items = JSON.parse(raw);
    if (!Array.isArray(items) || items.length !== executionChecks.length) throw Error();
    const checks = executionChecks.map((name, i) => {
      const item = items[i];
      if (item?.name !== name || typeof item.passed !== "boolean") throw Error();
      return { name, passed: item.passed, detail: typeof item.detail === "string" ? item.detail.slice(0, 240) : undefined };
    });
    return { passed: checks.every(row => row.passed), checks };
  } catch {
    return failure("container", "invalid_execution_evidence", true);
  }
}

async function engineFor(container: string | undefined, image: string) {
  for (const engine of container ? [container] : ["docker", "podman"]) {
    if (!["docker", "podman"].includes(engine)) continue;
    const path = Bun.which(engine);
    if (!path) continue;
    try {
      const probe = Bun.spawn([path, "image", "inspect", image], { stdout: "ignore", stderr: "ignore", timeout: 10_000 });
      if (await probe.exited === 0) return path;
    } catch { /* A second installed engine may have the pinned image. */ }
  }
}

async function bundleGuest() {
  // Bundle only the trusted runner and MAO implementation. Candidate bytes are supplied later via stdin.
  const options = { entrypoints: [join(import.meta.dir, "execution-guest.ts")], target: "bun" as const, env: "disable" as const };
  const result = await Bun.build(options);
  if (result.outputs.length !== 1) throw Error("guest_bundle_failed");
  return new Uint8Array(await result.outputs[0].arrayBuffer());
}

export async function evaluateExecution(job: ExecutionJob): Promise<ExecutionResult> {
  const problem = checkExecutionJob(job);
  if (problem) return failure("launch", problem);
  const { skill, start, repair, brokenSource, image = machineBaseImage } = job;
  const input = JSON.stringify({ skill, start, repair, brokenSource });
  if (Buffer.byteLength(input) > 1_048_576) return failure("launch", "oversized_candidate");
  const directory = await mkdtemp(join(tmpdir(), "mao-prompt-execution-"));
  const name = "mao-prompt-execution-" + randomUUID();
  try {
    const argv = executionArgv(directory, name, image);
    const engine = await engineFor(job.container, image);
    if (!engine) return failure("container", "local_engine_or_image_unavailable", true);
    const bundle = await bundleGuest().catch(() => undefined);
    if (!bundle) return failure("container", "guest_bundle_failed", true);
    await writeFile(join(directory, "guest.js"), bundle, { mode: 0o444 });
    await chmod(directory, 0o755);
    const child = Bun.spawn([engine, ...argv], { stdin: Buffer.from(input), stdout: "pipe", stderr: "ignore" });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 95_000); });
    try {
      const result = await Promise.race([Promise.all([child.exited, new Response(child.stdout).text()]), timeout]);
      if (!result) {
        child.kill();
        await Bun.spawn([engine, "rm", "--force", name], { stdout: "ignore", stderr: "ignore", timeout: 10_000 }).exited;
        return failure("container", "execution_timeout");
      }
      const [code, output] = result;
      if (code !== 0) return failure("container", "container_exit_" + code, true);
      return executionEvidence(output);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return failure("container", "execution_environment_failed", true);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
