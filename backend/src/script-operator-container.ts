import { chmodSync, mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { OperatorScriptBundle } from "./operator-skills";
import { dirname, join } from "node:path";
import type { ContainerProvider, Mount } from "../runtime/podman";
import { machineBaseImage } from "../runtime/machine-service-ports";
import { randomUuid } from "./legacy/foundation";

const runnerPath = "/mao/operator-script";
const resultPath = "/tmp/mao-operator-records";
const maxResultBytes = 1024 * 1024;

export const operatorScriptInputPath = runnerPath + "/input.json";

export async function runOperatorScript(
  provider: ContainerProvider,
  source: string | OperatorScriptBundle,
  input: unknown,
  env: Record<string, string>,
  mounts: Mount[],
  signal: AbortSignal,
): Promise<string> {
  const local = provider.name === "local";
  const root = mkdtempSync(join(tmpdir(), "mao-operator-script-"));
  try {
    if (!local) chmodSync(root, 0o755);
    const managed = typeof source !== "string";
    const relative = managed ? "skill/" + source.entry : "operator.mjs";
    const runner = join(root, relative);
    const payload = join(root, "input.json");
    if (managed) {
      for (const file of source.files) {
        if (!file.path.split("/").every(segment => /^[a-z0-9][a-z0-9_.-]*$/i.test(segment) && !segment.includes(".."))) {
          throw new Error("operator-script-invalid-bundle");
        }
        const path = join(root, "skill", file.path);
        mkdirSync(dirname(path), { recursive: true });
        await Bun.write(path, file.content);
        chmodSync(path, 0o444);
      }
      if (!source.files.some(file => file.path === source.entry)) throw new Error("operator-script-invalid-bundle");
    } else await Bun.write(runner, source);
    await Bun.write(payload, JSON.stringify(input));
    if (!local) {
      chmodSync(runner, 0o644);
      chmodSync(payload, 0o644);
      await provider.ensureImage?.(machineBaseImage);
    }
    signal.throwIfAborted();
    const sandbox = await provider.open({
      name: "mao-bun-operator-" + randomUuid(),
      image: machineBaseImage,
      network: "none",
      workdir: local ? runnerPath : "/tmp",
      env,
      cpus: 1,
      memoryMb: 256,
      pids: 32,
      tmpMb: 16,
      command: local ? undefined : ["sleep", managed ? "86460" : "180"],
      mounts: [{ source: root, target: runnerPath, readonly: true }, ...mounts],
    });
    let closing: Promise<void> | undefined;
    const close = () => closing ??= sandbox.close();
    const abort = () => { void close().catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      const logs = { stdout: join(root, "stdout"), stderr: join(root, "stderr") };
      const execution = await sandbox.exec(local ? [process.execPath, "--no-env-file", runner] : ["/bin/sh", "-c",
        "exec bun --no-env-file run " + runnerPath + "/" + relative + " >" + resultPath + " 2>/dev/null"], { ...logs, timeoutMs: managed ? 86_400_000 : 30_000 });
      signal.throwIfAborted();
      if (execution.timedOut) throw new Error("operator-script-timeout");
      if (execution.exitCode !== 0) throw new Error("operator-script-execution-failed");
      const read = local ? undefined : await sandbox.exec(["head", "-c", String(maxResultBytes + 1), resultPath], { ...logs, timeoutMs: 5_000 });
      const result = Bun.file(logs.stdout);
      if ((read && (read.timedOut || read.exitCode !== 0)) || result.size > maxResultBytes) throw new Error("operator-script-output-unavailable");
      return await result.text();
    } finally {
      signal.removeEventListener("abort", abort);
      await close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
